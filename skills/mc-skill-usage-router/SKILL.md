---
name: mc-skill-usage-router
description: 为智脉当前工单挑选主技能和必要的检查，避免重复启动相似的流程。
---

# 按阶段选技能

从本项目当前步骤、受理人、已启用技能和交付物开始。不得把其他项目的工具、云环境或发布权限带过来。

1. 先保留步骤指定的主技能。若用户点名某项能力，确认该技能已启用、与角色相符，再补充使用。不要因为名字相近而同时启动多个同类流程。
2. 产品经理澄清代码影响面时可读 mc-explore-codebase。实现按 mc-executing-plans 分步执行。出现失败时，能稳定复现的选 mc-systematic-debugging，间歇性或性能问题选 mc-diagnosing-bugs，需要追踪依赖时选 mc-debug-issue。只选其一，证据不足再调整。
3. 代码差异审查、实现自测和独立验收按 mc-gstack 分流。没有浏览器时记录无法验证的界面，不能把单元测试写成用户实测。
4. 运营复验和运维交付都核对版本，终态用 mc-verification-before-completion 检查证据。未经授权不要触发外部通知、发布或切换云平台。

交接中只记主技能、所用辅助技能、选择依据和仍缺的证据。进入下一阶段后重新判断。

来源为 Multica 工作区技能 `skill-usage-router`，本文为智脉适配版。
