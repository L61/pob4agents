# 史实珠宝（Timeless Jewels）

`pob2 timeless` 针对 PoE2 `1_0` 天赋树上的英雄的悲歌（Heroic Tragedy）和不朽之恨（Undying Hate）。`list`、`predict` 和 `search` 都能离线使用。`rank` 要求已载入构筑。

## 指定插槽和编号

```sh
pob2 timeless list
pob2 timeless list heroic --socket 21984 --json
pob2 timeless predict heroic --socket 21984 --seed 6790 --conqueror Vorana
```

`--socket` 填天赋树的珠宝孔 ID。`list` 列出 60 个可用插槽，加 `--socket` 可以查看孔内每个原始大点的 ID、名称和解锁条件类别。可用 `heroic`、`undying`、完整英文名或国服珠宝名选系列。`list --json` 还列出替换池及属性，便于按效果找名称。

以孔 `21984`、编号 `6790` 为例，隐藏值是 `17962`，大点 `7782` 从 Touch of the Grave 变为 Sensible Precautions。换孔后要重新计算。征服者决定基石的替换，省略 `--conqueror` 时基石结果为 `null`。`--conqueror` 支持国际服、国服和台服的名称，例如 `Medved`、`梅德维德`、`梅德偉`。

## 从目标大点反查

```sh
pob2 timeless search heroic --socket 21984 --want "Natural Energies" --want "Natural Energies" --limit 5
pob2 timeless search heroic --socket 60735 --want "61104=Natural Energies" --want "27761=Natural Energies" --conqueror Medved --trade --realm cn
```

- 每个 `--want` 要求一个独立命中。重复两次表示至少两处。用英文名或数据 ID（例如 `kalguur_notable35`）指定替换结果。`原大点ID=替换名称` 要求指定位置命中。
- 默认统计范围内的普通大点，包含尚未分配的点。只考虑构筑中的指定大点时，加 `--nodes 61104,27761`。条件解锁点需要明确列入 `--nodes`，可否分配取决于构筑。仅涂油点不计入命中。
- 搜索按命中数降序、编号升序排列。`totalMatches` 是符合条件的编号总数。`--limit` 只限制返回数量，默认 20。多个编号可以给出完全相同的结果。
- 第一个例子匹配 251 个编号，第二个匹配 24 个。第二例中 `6309` 有四个命中，另两个是 `46182` 和 `22532`。能否利用额外命中取决于实际加点。
- `--trade` 要求提供 `--conqueror`，可加 `--realm intl|tw|cn` 和 `--league`。每个返回的编号有一个即时直购链接，生成链接无需登录。市集无法通过该链接确认亵渎覆盖和词缀顺序，购买前请核实物品。

## 不朽之恨的亵渎覆盖

```sh
pob2 timeless predict undying --socket 60735 --seed 20173 --override "Certain Hand" --override "Unburdened Shadow"
pob2 timeless search undying --socket 60735 --override "Certain Hand" --want "9472=Certain Hand"
```

按物品上的先后顺序输入最多两条指定大点替换的亵渎词缀。第一例中 Certain Hand 落在 Catapult（`9472`），Unburdened Shadow 落在 Wasting（`51213`）。`overwritten` 记录覆盖前的基础替换。若覆盖落在仅涂油点，`inactiveOverrides` 单列这个结果。没有指定 `--override` 时只计算基础替换。其他亵渎属性、腐化词缀和贡品门槛的实际收益需要结合具体物品和构筑判断。

## 按当前构筑试算

```sh
pob2 timeless rank heroic --socket 60735 --conqueror Medved --seeds 6309,2722,3952 --metric ehp --target main
```

`--seeds` 接受 1 至 256 个不同的整数编号。英雄的悲歌可用 100–8000，不支持亵渎覆盖。不朽之恨可用 79–30977，最多按物品顺序指定两条 `--override`。两端编号均可用。排名只读，不接受 `--apply`。直接调用协议 7 的 `timeless_rank` 时，外层参数和 `request` 中都要省略 `apply`。

目标插槽必须已分配，`--metric` 可以是 `dps`（默认）或 `ehp`。试算使用同一个构筑、已有加点和武器套。普通珠宝按被替换计算，已有史实珠宝或目标孔内会改变天赋范围的珠宝需要先移除。如果影响范围内有装备授予的天赋，引擎可能重新加载其原始效果，程序会停止试算并指出节点。试算不改变加点，也不会替你购买物品。

结果包含基准、影响范围内已分配的大点、每个候选的面板和差值。`dpsKey` 记录本批使用的伤害指标，优先使用正数 `FullDPS`，其次是 `CombinedDPS` 和 `TotalDPS`。EHP 使用 `TotalEHP`。差值相对于试算前的构筑计算，包含原珠宝被移除的影响。试算结束后会恢复构筑，核对面板数值和构筑 XML。

如果部分候选的替换效果无法解析或缺少对应面板，结果会标记 `complete=false`，并在 `excluded` 列出编号和原因。全部无法计算时命令报错。如果无法核实构筑已恢复，命令会停止并拒绝返回排名。此时导出仍使用槽位上次保存的构筑，下一次引擎计算会重新载入它。试算不占用撤销或重做记录。

如果试算出错但恢复成功，命令会报告原来的计算错误。如果恢复或构筑校验也失败，命令会返回 `POE2-BRIDGE-ERROR`（退出码 5），保留两次错误的内部记录，输出中不包含引擎诊断细节。

结果只覆盖给定候选和指定的大点覆盖，额外物品属性不参与试算。`timeless predict` 和 `search` 的命中数不能用于推算 DPS 或 EHP。排名使用与已装备珠宝相同的引擎接口，先核对亵渎词缀顺序和范围内可计分大点的替换，再试算已分配节点。仅涂油大点参与亵渎落点排序，引擎可能将其列在范围内，也可能省略。两种情况下它都不参与计分。查表不可用时无法排名，预测不一致的候选会被排除。

已装备的史实珠宝由引擎按当前树和 Historic 限制计算。`summary` 显示已装备构筑的面板，`tree view` 可显示匹配插槽和珠宝类型的实际替换。看到大点名称只说明落点已确定。例如 PoB2 0.28.1 能显示 `Grand Tribute` 的位置，但无法解析其拾取范围效果，若已分配该大点，排名将排除这个候选。

## 数据与复核

两类珠宝的编号范围分别是 100–8000 和 79–30977。求解器使用游戏的 TinyMT32 变体，先按编号、类型、修订号和插槽原始行号生成 16 位值，再按原天赋 ID 独立进行加权抽样。只有生成亵渎覆盖时才需要额外的位置顺序和插槽参数。`--nodes` 在确定落点后才筛选命中。

实现依据和版本见 [ATTRIBUTION.md](../../ATTRIBUTION.md)。[数据生成步骤](../../tools/data-pipeline/README.md#timeless-jewels)固定上游输入。`packages/analyzer/test/timeless.test.ts` 包含公开的游戏观察记录和跨全部插槽的 11,000 个参考值。更新珠宝或天赋树数据时应重新检查孔位、候选顺序和权重。`timeless_live.test.ts` 在指定本地 PoB2 引擎时核对构筑恢复，并逐个实装珠宝对比 DPS 和 EHP。

开发者可在 `poe2/` 运行以下命令，把所有编号的计算结果与社区参考表的摘要进行比对。校验涵盖英雄的悲歌 4,938,125 项、不朽之恨 19,311,875 项和第一条亵渎覆盖 46,348,500 项。第二条覆盖由第一条的位置和两条词缀的标识计算，另用双词缀观察记录验证。这个比对不代表在游戏客户端逐一实测。

```sh
pnpm --filter @pob4agents/analyzer build
node packages/analyzer/dist/test/verify_timeless.js
```
