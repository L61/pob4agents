-- SPDX-License-Identifier: GPL-3.0-only
-- One GetMiscCalculator override per seed. Do not install the item or edit spec.nodes,
-- spec.allocNodes, tree.legion, or the player's selected +5 attributes.
local H = require("pob_host")
local M = {}
local attributes = { Attribute = true, Strength = true, Dexterity = true, Intelligence = true }

local function finite(n)
	if type(n) == "number" and n == n and math.abs(n) < math.huge then return n end
end

local function read_stats(out, key)
	return H.json_obj({ dps = finite(out[key]), ehp = finite(out.TotalEHP), tribute = finite(out.Tribute) })
end

local function shadow_node(spec, node, effect, conquest)
	local copy = {}
	for k, v in pairs(node) do copy[k] = v end
	setmetatable(copy, getmetatable(node))
	copy.conqueredBy = conquest
	copy.allocMode = node.allocMode or 0
	copy.sd = {}
	copy.unknown, copy.extra = false, false
	if effect then
		copy.dn = effect.dn
		for _, line in ipairs(effect.sd) do table.insert(copy.sd, line) end
	elseif conquest.conqueror.type == "abyss" then
		-- Match PassiveSpec:BuildAllDependsAndPaths for selected attributes, including WS3.
		if attributes[node.dn] then
			for _, line in ipairs(node.sd) do table.insert(copy.sd, line) end
			table.insert(copy.sd, "+3 to Tribute")
		else
			error("Missing Abyssal small passive", 0)
		end
	else
		for _, line in ipairs(node.sd) do table.insert(copy.sd, line) end
	end
	-- Builds a fresh ModList sourced to this node, including the Keystone mod.
	spec.tree:ProcessStats(copy)
	if copy.unknown or copy.extra then
		error("Unmodelled passive: " .. tostring(copy.dn), 0)
	end
	if copy.type == "Normal" then spec:ReconnectNodeToClassStart(copy) end
	return copy
end

local function validate_socket(build, p)
	local spec = build.spec
	if spec.treeVersion ~= p.treeVersion or spec.treeVersion ~= "1_0" or not spec.tree.jewelSlots or
		spec.tree.jewelSlots[p.socketIndex + 1] ~= p.socketId then
		return "Timeless data does not match this tree or socket index."
	end
	local slot = build.itemsTab.sockets[p.socketId]
	local node = spec.allocNodes[p.socketId]
	if not slot or not node then return "Allocate the requested jewel socket first." end
	for id, other in pairs(build.itemsTab.sockets) do
		if spec.allocNodes[id] then
			local old = build.itemsTab.items[other.selItemId]
			if old and ((old.base and old.base.subType == "Timeless") or (old.jewelData and old.jewelData.conqueredBy)) then
				return "Remove the existing Historic jewel before ranking. Its base result may lack seed replacements."
			end
			if id == p.socketId and old and (old.jewelRadiusIndex or
				(old.jewelData and (old.jewelData.intuitiveLeapLike or old.jewelData.fromNothingKeystone))) then
				return "Remove the existing radius jewel first. Replacing it can change passive connectivity."
			end
		end
	end
	local in_radius = node.nodesInRadius and node.nodesInRadius[4]
	if not in_radius then return "The live socket has no Very Large radius." end
	local indexes = {}
	for i, id in ipairs(p.nodeIds) do
		local original = in_radius[id]
		if not original or original.type ~= "Notable" then return "Timeless notable list disagrees with the live tree." end
		indexes[id] = i
	end
	local selected, allocated = {}, {}
	local granted = build.calcsTab.mainEnv and build.calcsTab.mainEnv.grantedPassives or {}
	for id, original in pairs(in_radius) do
		if original.type == "Notable" and not original.ascendancyName and not indexes[id] then return "Timeless radius has changed." end
		local n = spec.allocNodes[id]
		-- CalcSetup re-adds item-granted passives from spec.nodes after addNodes.
		-- A trial would silently score the pre-conquest mod list for such a node.
		if granted[id] or (n and n.isGrantedPassive) then
			return "Cannot rank a socket covering an item-granted passive (#" .. id .. ")."
		end
		if n and not n.ascendancyName and (n.type == "Normal" or n.type == "Notable" or n.type == "Keystone") then
			table.insert(selected, n)
			if n.type == "Notable" then table.insert(allocated, id) end
		end
	end
	table.sort(allocated)
	return nil, slot, indexes, selected, allocated
end

local function evaluate(build, p, candidate, slot, indexes, selected, effects, calc, key)
	local item = H.make_obj("Item", candidate.itemText)
	local conquest = item and item.jewelData and item.jewelData.conqueredBy
	local leader = conquest and conquest.conqueror
	if not leader or tonumber(conquest.id) ~= candidate.seed or item.jewelRadiusIndex ~= 4 or
		leader.type .. "_keystone_" .. leader.id ~= p.keystoneId or
		not build.itemsTab:IsItemValidForSlot(item, slot.slotName) then
		error("Engine did not parse this Timeless Jewel or conqueror", 0)
	end
	local add, remove = {}, {}
	for _, node in ipairs(selected) do
		local id
		if node.type == "Notable" then
			id = candidate.replacements[indexes[node.id]]
			if not id then error("Missing notable replacement", 0) end
		elseif node.type == "Keystone" then
			id = p.keystoneId
		elseif leader.type == "abyss" and not attributes[node.dn] then
			id = "abyss_small_tribute"
		end
		if id and not effects[id] then error("Missing engine passive: " .. id, 0) end
		remove[node] = true
		add[shadow_node(build.spec, node, effects[id], conquest)] = true
	end
	local out = calc({ repSlotName = slot.slotName, repItem = item, addNodes = add, removeNodes = remove }, key == "FullDPS")
	if item.jewelData.limitDisabled then error("Historic limit exceeded", 0) end
	return read_stats(out, key)
end

local function run(p, tick)
	local build = H.get_build()
	local problem, slot, indexes, selected, allocated = validate_socket(build, p)
	if problem then return { unsupported = problem } end
	local effects = {}
	for _, effect in ipairs(build.spec.tree.legion.nodes) do effects[effect.id] = effect end
	for _, override in ipairs(p.overrides or {}) do
		effects[override.id] = { dn = override.name, sd = override.stats }
	end
	local calc, base = build.calcsTab:GetMiscCalculator()
	local key = (finite(base.FullDPS) or 0) > 0 and "FullDPS" or (finite(base.CombinedDPS) and "CombinedDPS" or "TotalDPS")
	local rows = {}
	for _, candidate in ipairs(p.candidates) do
		local ok, result = pcall(evaluate, build, p, candidate, slot, indexes, selected, effects, calc, key)
		if ok then
			result.seed = candidate.seed
			table.insert(rows, result)
		else
			table.insert(rows, { seed = candidate.seed, reason = tostring(result):sub(1, 200) })
		end
		tick()
	end
	local old = build.itemsTab.items[slot.selItemId]
	return { dpsKey = key, baseline = read_stats(base, key), replacedItem = old and old.name,
		allocatedNotables = allocated, rows = rows }
end

M.rpc_handlers = {
	eval_timeless = function(p)
		return H.with_batch_gc(function(tick) return run(p, tick) end)
	end,
}
return M
