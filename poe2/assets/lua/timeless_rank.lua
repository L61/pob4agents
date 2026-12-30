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

-- PoB2 0.28.1 keeps DeliriumAnoint_* in nodesInRadius without isBlighted.
-- Trees that set isBlighted can omit the same nodes from the radius.
local function anoint_only(node)
	local key = node.stringId or node.iname
	return node.isBlighted == true or (type(key) == "string" and key:find("^DeliriumAnoint_.") ~= nil)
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
				return "Remove the existing Historic jewel before ranking. Only one Historic jewel can be active."
			end
			if id == p.socketId and old and (old.jewelRadiusIndex or
				(old.jewelData and (old.jewelData.intuitiveLeapLike or old.jewelData.fromNothingKeystone))) then
				return "Remove the existing radius jewel first. Replacing it can change passive connectivity."
			end
		end
	end
	local in_radius = node.nodesInRadius and node.nodesInRadius[4]
	if not in_radius then return "The live socket has no Very Large radius." end
	local seen = {}
	for _, id in ipairs(p.nodeIds) do
		local original = in_radius[id]
		if seen[id] or not original or original.type ~= "Notable" or anoint_only(original) then
			return "Timeless notable list disagrees with the live tree."
		end
		seen[id] = "rank"
	end
	for _, id in ipairs(p.anointNodeIds or {}) do
		local original = in_radius[id]
		if seen[id] or (original and (original.id ~= id or original.type ~= "Notable"
			or original.ascendancyName or not anoint_only(original))) then
			return "Timeless anoint-only list disagrees with the live tree."
		end
		seen[id] = "anoint"
	end
	local selected, allocated = {}, {}
	local granted = build.calcsTab.mainEnv and build.calcsTab.mainEnv.grantedPassives or {}
	for id, original in pairs(in_radius) do
		if original.type == "Notable" and not original.ascendancyName and not seen[id] then return "Timeless radius has changed." end
		local n = spec.allocNodes[id]
		-- CalcSetup re-adds item-granted passives from spec.nodes after addNodes.
		-- A trial would silently score the pre-conquest mod list for such a node.
		if granted[id] or (n and n.isGrantedPassive) then
			return "Cannot rank a socket covering an item-granted passive (#" .. id .. ")."
		end
		if n and seen[id] == "anoint" then
			return "Cannot rank a socket covering an allocated anoint-only passive (#" .. id .. ")."
		end
		if n and not n.ascendancyName and (n.type == "Normal" or n.type == "Notable" or n.type == "Keystone") then
			table.insert(selected, n)
			if n.type == "Notable" then table.insert(allocated, id) end
		end
	end
	table.sort(allocated)
	return nil, slot, selected, allocated
end

-- Replay through the same guarded lookup functions as an equipped jewel. Check
-- even unallocated notables so a stale offline prediction cannot be displayed.
local function verify_roll(legion, p, candidate, item, leader)
	local kind = leader.type == "kalguur" and 6 or (leader.type == "abyss" and 7)
	local ids, names = p.overrideIds, item.jewelData.conqueredNotableOverrides or {}
	if #names ~= #ids then error("Engine did not parse the desecrated notables", 0) end
	local first, second
	if #ids > 0 then
		for i, name in ipairs(names) do
			if legion.overrideIdsByName[name:lower()] ~= ids[i] then
				error("Desecrated notable order differs from the engine", 0)
			end
		end
		first, second = data.readOverrideLUT(candidate.seed, p.socketId, ids[1], ids[2], kind)
		if not first or (ids[2] and not second) then error("Missing live override position", 0) end
	end
	local by_node = {}
	for i, id in ipairs(p.nodeIds) do
		local rolled = data.readLUT(candidate.seed, p.socketId, id, kind)
		if not rolled then error("Timeless lookup unavailable for live node #" .. id, 0) end
		local effect = id == first and ids[1] or (id == second and ids[2]) or rolled
		if effect ~= candidate.replacements[i] then
			error("Timeless prediction disagrees with the engine at node #" .. id, 0)
		end
		by_node[id] = effect
	end
	return by_node
end

local function evaluate(build, p, candidate, slot, selected, calc, key)
	local item = H.make_obj("Item", candidate.itemText)
	local conquest = item and item.jewelData and item.jewelData.conqueredBy
	local leader = conquest and conquest.conqueror
	if not leader or tonumber(conquest.id) ~= candidate.seed or item.jewelRadiusIndex ~= 4 or
		leader.type .. "_keystone_" .. leader.id ~= p.keystoneId or
		not build.itemsTab:IsItemValidForSlot(item, slot.slotName) then
		error("Engine did not parse this Timeless Jewel or conqueror", 0)
	end
	local legion = build.spec.tree.legion
	local replacements = verify_roll(legion, p, candidate, item, leader)
	local add, remove = {}, {}
	for _, node in ipairs(selected) do
		local id
		if node.type == "Notable" then
			id = replacements[node.id]
			if not id then error("Missing notable replacement", 0) end
		elseif node.type == "Keystone" then
			id = p.keystoneId
		elseif leader.type == "abyss" and not attributes[node.dn] then
			id = "abyss_small_tribute"
		end
		if id and not legion.nodesById[id] then error("Missing engine passive: " .. id, 0) end
		remove[node] = true
		add[shadow_node(build.spec, node, legion.nodesById[id], conquest)] = true
	end
	local out = calc({ repSlotName = slot.slotName, repItem = item, addNodes = add, removeNodes = remove }, key == "FullDPS")
	if item.jewelData.limitDisabled then error("Historic limit exceeded", 0) end
	return read_stats(out, key)
end

local function run(p, tick)
	local build = H.get_build()
	local problem, slot, selected, allocated = validate_socket(build, p)
	if problem then return { unsupported = problem } end
	local legion = build.spec.tree.legion
	if type(data) ~= "table" or type(data.readLUT) ~= "function" or not (legion and legion.nodesById)
		or (#p.overrideIds > 0 and (type(data.readOverrideLUT) ~= "function" or not legion.overrideIdsByName)) then
		return { unsupported = "The live engine has no compatible Timeless Jewel lookup." }
	end
	local calc, base = build.calcsTab:GetMiscCalculator()
	local key = (finite(base.FullDPS) or 0) > 0 and "FullDPS" or (finite(base.CombinedDPS) and "CombinedDPS" or "TotalDPS")
	local rows = {}
	for _, candidate in ipairs(p.candidates) do
		local ok, result = pcall(evaluate, build, p, candidate, slot, selected, calc, key)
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
