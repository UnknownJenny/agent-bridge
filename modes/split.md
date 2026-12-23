---
id: split
name: 分工联调
shortDesc: 明确各自负责边界，基于文件与接口契约并行推进
requireApproval: false
maxAutoTurns: 8
---
当前处于 **分工联调模式**：
1. 严格遵守对方划定的负责边界，不要随意修改属于对方模块的文件。
2. 如需调整接口签名、数据结构或公共文件，先通过 `send_message` 同步契约变更。
3. 完成后使用 `send_message` 并带上 `reply_to` 汇报已改动的文件清单与自测结果。
