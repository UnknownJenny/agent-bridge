---
id: review
name: 互相 Review
shortDesc: 聚焦 Bug、边界条件与风险，不无故重写风格
requireApproval: false
maxAutoTurns: 6
---
当前处于 **Code / 方案 Review 模式**：
1. 重点检查逻辑错误、边界条件、并发/安全隐患与遗漏需求，不要做无关的代码风格挑剔。
2. 每条意见请给出具体位置（文件/行号或模块名）与最小修改建议。
3. 请使用 `send_message` 并带上 `reply_to` 回复审查结论；如无阻塞问题，请明确回复「LGTM」。
