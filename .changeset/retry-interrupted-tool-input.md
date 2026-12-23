---
"dustcode": patch
---

Retry interrupted responses that were still streaming arguments for a local tool, even if the model already displayed a progress message. Do not replay a response that produced a complete tool call.
