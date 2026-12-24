// Writes the static demo login page (static-demo/index.html). Demo accounts only; no real security.
const fs = require("fs");
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Hotel Mahi's Gateway ERP (Demo)</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;grid-template-columns:1.1fr 1fr;font-family:Inter,system-ui,"Segoe UI",sans-serif;background:#fff;color:#000;-webkit-font-smoothing:antialiased}
.hero{background:linear-gradient(160deg,#2f4f8f,#1e3566);color:#fff;padding:48px;display:flex;flex-direction:column;justify-content:space-between;position:relative;overflow:hidden}
.hero:before{content:"DEMO";position:absolute;right:-40px;bottom:-60px;font:900 280px/1 system-ui;color:rgba(255,255,255,.06);letter-spacing:.05em}
.logo{width:44px;height:44px;border-radius:10px;background:#fff;color:#2f4f8f;display:grid;place-items:center;font-weight:800}
.hero h2{font-size:40px;line-height:1.1;margin:0 0 14px;letter-spacing:-.03em;max-width:460px}.hero p{color:#c9d6f0;max-width:420px;line-height:1.6;margin:0}
.hero ul{list-style:none;padding:0;margin:28px 0 0;display:grid;grid-template-columns:1fr 1fr;gap:10px 24px;font-size:14px;color:#e3ebfa;max-width:460px}.hero li:before{content:"— ";color:#737373}
.pane{display:grid;place-items:center;padding:32px;background:#f5f7fb}
form{width:100%;max-width:380px}
.tag{display:inline-block;background:#2f4f8f;color:#fff;font-weight:700;font-size:11px;letter-spacing:.16em;padding:5px 10px;border-radius:4px}
h1{margin:16px 0 4px;font-size:28px;letter-spacing:-.03em}.sub{margin:0 0 24px;color:#525252;font-size:14px}
label{display:block;font-size:13px;font-weight:600;margin:16px 0 6px}
input{width:100%;height:46px;border:1px solid #d4d4d4;border-radius:8px;padding:0 14px;font-size:15px;background:#fff}input:focus{outline:3px solid #dbe5f7;border-color:#2f4f8f}
button{margin-top:22px;width:100%;height:48px;border:0;border-radius:8px;background:#2f4f8f;color:#fff;font-size:15px;font-weight:600;cursor:pointer}button:hover{background:#243d70}
.err{display:none;margin-top:14px;color:#a32117;background:#fdeeee;border:1px solid #f3c9c5;border-radius:8px;padding:10px;font-size:13px;background:#fff}
.box{margin-top:22px;border:1px solid #d3dcee;border-radius:8px;padding:12px 14px;font-size:12.5px;color:#344054;line-height:1.6;background:#eef2fa}
@media(max-width:820px){body{grid-template-columns:1fr}.hero{display:none}}
</style></head><body>
<section class="hero"><div class="logo">RR</div><div><h2>Run the whole hotel from one screen.</h2><p>Front office, housekeeping, restaurant and bar, inventory, accounts, HR and approvals in one system.</p>
<ul><li>Front office</li><li>Housekeeping</li><li>Restaurant &amp; bar</li><li>Inventory</li><li>Accounts</li><li>HR &amp; payroll</li></ul></div><div style="font-size:12px;color:#a9bce3">Hotel Mahi's Gateway ERP · Product demo</div></section>
<section class="pane"><form id="f" autocomplete="off"><span class="tag">DEMO</span><h1>Sign in</h1><p class="sub">Hotel Mahi's Gateway ERP</p>
<label for="u">Username</label><input id="u" name="u" autocapitalize="none" autofocus required>
<label for="p">Password</label><input id="p" name="p" type="password" required>
<div class="err" id="e">Wrong username or password</div><button>Sign in</button>
<div class="box"><b>This is a demo.</b> No real backend or database. Every screen shows fixed sample data, it is read-only, and nothing is saved.<br>Try <b>owner</b> / <b>Demo@12345</b></div></form></section>
<script>
var USERS=["owner","admin","frontdesk","accountant","hr","store","manager","bar","supervisor","hk","hksup","waiter","kitchen","tech","maint"];
document.getElementById("f").addEventListener("submit",function(ev){ev.preventDefault();var u=document.getElementById("u").value.trim().toLowerCase(),p=document.getElementById("p").value;
if(USERS.indexOf(u)>=0&&p==="Demo@12345"){location.href="/s/"+u+"/"}else{document.getElementById("e").style.display="block"}});
</script></body></html>`;
fs.writeFileSync("static-demo/index.html", html);
