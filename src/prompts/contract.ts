export const SUBMIT_TOOL_CONTRACT = `【提交契约】
你通过 submit_chapter_output 提交：content 是完整正文，changes 是结构化对象。工具会按本章生成契约现场验收；返回 accepted:false 时，按 issues 修改后再次提交，直到 accepted:true。

- 禁止在回复里输出正文、---CHANGES--- 或任何 JSON 文本；正文只放在 content 参数。
- changes 六键齐全，即使为空也要写空数组：chapter_id / fact_updates / foreshadow_actions / new_entities / conflict_updates / time_advance。只写 chapter_id 会被直接判失败。
- fact_updates 每条：entity_id / dim / field / value / reason；dim 只能取 state|location|relation|conflict|item|secret。
- new_entities 每条：temp_id（tmp_ 开头）/ kind / name；人物必须带 profile 专业档案，地点/组织/物品也按类型补 profile。
- conflict_updates 引用本章新冲突时，程序会自动补建冲突实体；有完整档案时先写进 new_entities（kind=conflict），再用它的 temp_id。

【示例】
submit_chapter_output({
  "content": "张三把最后一张纸压在镇纸底下晾着。墨迹未干，风从河面吹来，带着腥气。他数了数铜板，四文，够两个炊饼。老艄公撑着竹篙从雾里出来……（此处继续写到完整正文，字数达到目标区间下限，不写省略号或占位话）",
  "changes": {
    "chapter_id": "ch_xxx",
    "fact_updates": [
      { "entity_id": "ent_zhang", "dim": "state", "field": "处境", "value": "在渡口摆渡为生", "reason": "正文第二段接下摆渡的活" }
    ],
    "foreshadow_actions": [
      { "code": "FS-001", "action": "setup", "tier": 2, "note": "渡船底藏物首次出现" }
    ],
    "new_entities": [
      { "temp_id": "tmp_oldboatman", "kind": "character", "name": "老艄公", "aliases": ["老船工"], "role": "supporting",
        "profile": { "appearance": "六十岁上下，背微驼，左手缺半截小指", "personality": "嘴上刻薄，心里护短", "desire": "守住最后的渡口", "fear": "渡船被收走", "voice": "句子短，爱用渡口语，训人时不抬嗓门", "habit": "说话前先敲两下竹篙" } }
    ],
    "conflict_updates": [],
    "time_advance": { "day": 1 }
  }
})

【正反例】
- 正确：content 是完整正文；changes 六键齐全，每条 fact_update 有 dim/field/value/reason。
- 错误：content 写「（本章已提交）」；changes 只写 {"chapter_id":"..."}；把快照结构当 changes；用 old_value/new_value 代替 value。

【自检】
- content 是否达到目标字数区间下限，是完整正文而不是开头或占位话？
- changes 六个 key 是否齐全？每条 fact_update 是否有 dim/field/value/reason？
- 是否把快照结构当成了 CHANGES？`;
