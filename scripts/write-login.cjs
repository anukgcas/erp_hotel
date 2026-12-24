// Writes the static demo login page (static-demo/index.html). Demo accounts only; no real security.
const fs = require("fs");
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Hotel Mahi's Gateway ERP</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f172a;padding:20px}
.card{width:100%;max-width:400px;background:#fff;border-radius:18px;padding:32px;box-shadow:0 20px 50px rgba(0,0,0,.35)}
h1{margin:0 0 4px;font-size:22px;color:#0f172a}p{margin:0 0 22px;color:#64748b;font-size:14px}label{display:block;font-size:14px;font-weight:600;color:#334155;margin:14px 0 6px}
input{width:100%;min-height:48px;border:1px solid #cbd5e1;border-radius:10px;padding:0 14px;font-size:16px}input:focus{outline:2px solid #fbbf24;border-color:#fbbf24}
button{margin-top:22px;width:100%;min-height:50px;border:0;border-radius:10px;background:#0f172a;color:#fff;font-size:16px;font-weight:600;cursor:pointer}button:hover{background:#334155}
.err{display:none;margin-top:14px;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:10px;font-size:14px}.note{margin-top:18px;font-size:12px;color:#94a3b8;text-align:center}
</style></head><body><form class="card" id="f" autocomplete="off"><h1>Hotel Mahi's Gateway ERP</h1><p>Sign in to the demo (sample data, read-only)</p>
<label for="u">Username</label><input id="u" name="u" autocapitalize="none" autofocus required>
<label for="p">Password</label><input id="p" name="p" type="password" required>
<div class="err" id="e">Wrong username or password</div><button>Sign in</button><div class="note">Demo build: no real data, nothing is saved.</div></form>
<script>
var USERS=["owner","admin","frontdesk","accountant","hr","store","manager","bar","supervisor","hk","hksup","waiter","kitchen","tech","maint"];
document.getElementById("f").addEventListener("submit",function(ev){ev.preventDefault();var u=document.getElementById("u").value.trim().toLowerCase(),p=document.getElementById("p").value;
if(USERS.indexOf(u)>=0&&p==="Demo@12345"){location.href="/s/"+u+"/"}else{document.getElementById("e").style.display="block"}});
</script></body></html>`;
fs.writeFileSync("static-demo/index.html", html);
