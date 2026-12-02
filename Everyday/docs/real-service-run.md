# Runs against real services

## ntfy.sh

`npm run demo:real`, recorded on 2 December 2026 at 19:01 during the event, exactly as printed. The account it shows was created at ntfy.sh by this run and deleted by it.

```
Blindfold against a real service. Node v25.8.1. Needs internet access.
Service: ntfy.sh, a notification service with accounts and access tokens. Nobody in this repository controls it.
One throwaway account is created there and deleted at the end.

[1/5] One-time owner setup
      vault created; broker started with the key in its memory only
      policy: the agent may register with "ntfy"; recipe demo/recipes/ntfy.mjs pinned by SHA-256

[2/5] The agent works through MCP (this is everything a model would see)
      -> register {service:"ntfy"}
      <- {ref:"vault://ntfy/account",status:"registered",via:"ntfy.sh account API (generated user name and password)",account:"blindfold-6d819e5eb978"}
      -> provision {service:"ntfy",kind:"api_token",scopes:["publish"]}
      <- {ref:"vault://ntfy/api-token",kind:"api_token",scopes:["publish"]}
      -> provision {service:"ntfy",kind:"api_token",scopes:["admin"],name:"wide-token"}
      <- {error:"scope_not_allowed",message:"Scopes not allowed by the recipe: admin.",hint:"Allowed scopes: publish."}
      -> deliver {target:"notifier",env:{"NTFY_TOKEN":"vault://ntfy/api-token"}}
      <- {target:"notifier",status:"running",health:"ok",port:58779,url:"http://127.0.0.1:58779",delivered:["NTFY_TOKEN"],mode:"proxy",note:"The application holds local stand-ins only; the real values stay inside Blindfold."}

[3/5] The application uses the secret without holding it
      POST http://127.0.0.1:58779/notify -> 200 {username:"blindfold-6d819e5eb978",topic:"blindfold-6d819e5eb978-demo",message_id:"BfyiPFl7CUeP",tokens_as_seen:["[vault://ntfy/api-token]"]}
      ntfy.sh recognised the application as the new account: the gateway put the real token in on the way out
      ntfy.sh lists the token in its answer; the gateway replaced it before the application saw it (tokens_as_seen)

[4/5] Revocation is real at the provider
      -> revoke {ref:"vault://ntfy/api-token"}
      <- {ref:"vault://ntfy/api-token",status:"revoked"}
      owner-side check at ntfy.sh with the real token: HTTP 200 before revoke, HTTP 401 after
      POST http://127.0.0.1:58779/notify after revocation -> 401
      owner-side cleanup: the throwaway account is deleted at ntfy.sh -> HTTP 200

[5/5] Leak scan: every secret value against everything a model could read
      3 values x 6 surfaces (tool results and errors, audit log, application log, demo output, application environment, Blindfold home on disk),
      raw, base64, hex and URL-encoded: 0 found
      control: a planted base64 leak -> caught

PASS on a real service. An account was created at ntfy.sh, used by an application through the gateway, its token revoked, and deleted.
      Places where a model can read a secret value: 0. The account password never left the vault.
```

## mail.tm

`npm run demo:real:mailtm`, recorded at 18:41, exactly as printed. The mailbox it shows was created at mail.tm by this run and deleted by its `revoke` step. Three minutes later mail.tm's API answered HTTP 504 and stayed unavailable for the rest of the event; the command then stops with a message and exit code 2 instead of running.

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
