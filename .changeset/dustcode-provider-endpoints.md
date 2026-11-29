---
"dustcode": patch
"@kilocode/cli": patch
---

Limit automatic Google Vertex and Cloudflare AI Gateway credentials to their intended HTTPS endpoints while preserving explicit custom endpoints and credentials. Treat blank endpoint settings as unset and report invalid Azure resource names or Vertex regions when the selected model needs them.
