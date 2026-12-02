# A run against a real service

`npm run demo:real`, recorded on 2 December 2026 at 18:41 during the event, exactly as printed. The mailbox it shows was created at mail.tm by this run and deleted by its `revoke` step.

mail.tm is outside this repository and was not always available: three minutes after this run its API answered HTTP 504 for a while, and the command then stops with a message and exit code 2 instead of running. This file is the evidence for the case where a reviewer meets the same.

```
Blindfold against a real service. Node v25.8.1. Needs internet access.
Service: mail.tm, a disposable mailbox with a public API. Nobody in this repository controls it.
One throwaway mailbox is created there and deleted at the end.

[1/5] One-time owner setup
      vault created; broker started with the key in its memory only
      policy: the agent may register with "mailtm"; recipe demo/recipes/mailtm.mjs pinned by SHA-256

[2/5] The agent works through MCP (this is everything a model would see)
      -> register {service:"mailtm"}
      <- {ref:"vault://mailtm/account",status:"registered",via:"mail.tm public API (generated address and password)",account:"blindfold-9d73751ce5db@euploading.com"}
      -> provision {service:"mailtm",kind:"api_token",scopes:["mailbox:read"]}
      <- {ref:"vault://mailtm/api-token",kind:"api_token",scopes:["mailbox:read"]}
      -> provision {service:"mailtm",kind:"api_token",scopes:["mailbox:write"],name:"wide-token"}
      <- {error:"scope_not_allowed",message:"Scopes not allowed by the recipe: mailbox:write.",hint:"Allowed scopes: mailbox:read."}
      -> deliver {target:"mailcheck",env:{"MAILTM_TOKEN":"vault://mailtm/api-token"}}
      <- {target:"mailcheck",status:"running",health:"ok",port:64296,url:"http://127.0.0.1:64296",delivered:["MAILTM_TOKEN"],mode:"proxy",note:"The application holds local stand-ins only; the real values stay inside Blindfold."}

[3/5] The application uses the secret without holding it
      GET http://127.0.0.1:64296/inbox -> 200 {address:"blindfold-9d73751ce5db@euploading.com",messages:0}
      the application reached mail.tm with a local stand-in; the gateway put the real token in on the way out

[4/5] Revocation is real at the provider
      -> revoke {ref:"vault://mailtm/api-token"}
      <- {ref:"vault://mailtm/api-token",status:"revoked"}
      owner-side check at mail.tm with the real token: HTTP 200 before revoke, HTTP 401 after (the mailbox is deleted)
      GET http://127.0.0.1:64296/inbox after revocation -> 401

[5/5] Leak scan: every secret value against everything a model could read
      3 values x 6 surfaces (tool results and errors, audit log, application log, demo output, application environment, Blindfold home on disk),
      raw, base64, hex and URL-encoded: 0 found
      control: a planted base64 leak -> caught

PASS on a real service. A mailbox was created at mail.tm, read by an application through the gateway, and deleted.
      Places where a model can read a secret value: 0. The mailbox password never left the vault.
```
