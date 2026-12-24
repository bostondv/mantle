// Tiny static assets for the server-rendered sign-in pages (front/auth.tsx). Served at /auth.css and /auth.js; the CSP is
// script-src and style-src 'self', so no inline code. The tokens are design/DESIGN.md's (mantle). Chrome 106 budget: no
// nesting, no color-mix, no dvh, no #rrggbbaa.
export const AUTH_CSS = `
@font-face{font-family:Baskervville;font-weight:400;font-display:swap;src:url(/fonts/baskervville-latin-400-normal.woff2) format("woff2")}
:root{--page:#F2EDE3;--card:#FAF8F3;--ink:#1E1B18;--muted:#635B51;--line:#E5DFD2;--field:#FFFFFF;--accent:#AB4929;--on-accent:#FAF8F3;--danger:#8B381D;--wash:#F6E5DD;--hair:#E5DFD2}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--page)}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;color:var(--ink);font:16px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
main{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:32px 24px;box-shadow:0 1px 2px rgba(30,27,24,.04),0 6px 20px rgba(30,27,24,.045)}
main.wide{max-width:960px;padding:0;overflow:hidden}
h1{font:400 30px/1.15 Baskervville,Baskerville,Georgia,serif;margin-bottom:12px}
p{color:var(--muted);margin-bottom:16px}
p b{color:var(--ink);font-weight:600}
.wordmark{display:block;width:124px;height:auto;margin-bottom:24px}
.stack{display:grid;gap:12px}
.stack+.stack,.stack+p,p+.stack{margin-top:12px}
button,.btn{font:inherit;font-size:16px;font-weight:600;min-height:48px;padding:0 20px;border-radius:999px;border:1px solid var(--line);cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;text-decoration:none;width:100%}
button{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}
button:disabled{opacity:.5;cursor:default}
.btn{background:var(--field);color:var(--ink)}
.btn.alt{background:transparent;color:var(--ink)}
.link{color:var(--accent);font-weight:600;text-decoration:none;display:inline-flex;align-items:center;min-height:44px}
input{font:inherit;font-size:16px;width:100%;min-height:48px;padding:0 16px;border-radius:14px;border:1px solid var(--line);background:var(--field);color:var(--ink)}
input.otp{font-size:28px;font-weight:600;letter-spacing:.3em;text-align:center;padding-left:.3em;font-variant-numeric:tabular-nums}
.choices{border:0;margin-bottom:20px}
.choice{display:flex;align-items:center;gap:12px;min-height:44px}
.choice input{width:20px;min-height:20px;height:20px;flex:none;accent-color:var(--accent)}
.or{display:flex;align-items:center;gap:12px;margin:12px 0;font-size:13px;color:var(--muted)}
.or::before,.or::after{content:'';flex:1;height:1px;background:var(--hair)}
.err{color:var(--danger);min-height:1.4em;margin-top:12px;font-size:15px}
.note{color:var(--muted);font-size:14px;margin:16px 0 0}
.label{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px}
.code{font-size:48px;line-height:1;letter-spacing:.12em;font-weight:600;font-variant-numeric:tabular-nums;text-align:center;color:var(--ink)}
.code .gap{display:inline-block;width:.35em}
.timer{font-size:14px;color:var(--muted);margin-top:12px;text-align:center}
.join-card{background:var(--wash);border-radius:14px;padding:16px;margin-bottom:20px;color:var(--ink)}
.join-card b{font-weight:600}
.pair{display:grid;grid-template-columns:1fr;max-height:none}
.pair-l,.pair-r{padding:24px}
.pair-r{border-top:1px solid var(--hair);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;background:var(--page)}
.steps{list-style:none;display:grid;gap:12px;margin-top:16px}
.steps li{display:flex;gap:12px;align-items:flex-start;font-size:15px;color:var(--ink)}
.steps li > b{width:28px;height:28px;border-radius:50%;background:var(--wash);color:var(--danger);display:grid;place-items:center;flex:none;font-size:14px;font-weight:600}
.qr{width:112px;height:112px;background:#fff;border-radius:12px;padding:6px;margin-top:20px}
.qr svg{width:100%;height:100%;display:block}
.waiting{margin-top:16px;display:flex;align-items:center;gap:10px;padding:10px 16px;border-radius:999px;background:var(--card);border:1px solid var(--line);font-size:14px;color:var(--muted)}
.pulse{width:8px;height:8px;border-radius:50%;background:var(--accent)}
.foot{margin-top:12px}
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin-bottom:24px;border-radius:999px;background:var(--page);border:1px solid var(--line)}
.tabs a{display:flex;align-items:center;justify-content:center;min-height:44px;border-radius:999px;color:var(--muted);font-weight:600;text-decoration:none}
.tabs a[aria-current]{background:var(--field);color:var(--ink);box-shadow:0 1px 2px rgba(30,27,24,.12)}
@media (min-width:700px){.pair{grid-template-columns:1fr 1fr;min-height:0}.pair-l{padding:36px 36px 28px}.pair-r{border-top:0;border-left:1px solid var(--hair);padding:36px}}
@media (min-width:700px) and (max-height:820px){.pair-l,.pair-r{padding-top:24px;padding-bottom:20px}}
`;

export const AUTH_JS = `
(function(){
  var err=document.getElementById('err');
  function show(m){if(err)err.textContent=m||''}
  function post(url,body){
    return fetch(url,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body||{})})
      .then(function(r){return r.json().catch(function(){return{}}).then(function(j){if(!r.ok)throw new Error(j.message||j.error||('Error '+r.status));return j})});
  }
  // Local development only: the "Sign in as" buttons (the server renders them only when the mock identity is on).
  document.addEventListener('click',function(e){
    var b=e.target.closest&&e.target.closest('[data-dev-member]');
    if(!b)return;
    show('');
    post('/api/auth/dev-signin',{member_id:b.getAttribute('data-dev-member'),next:b.getAttribute('data-next')||undefined})
      .then(function(j){location.replace(j.next||'/')})
      .catch(function(x){show(x.message)});
  });
  // A signed-in page with nothing else to do (a household still being set up): Sign out.
  var out=document.querySelector('[data-signout]');
  if(out)out.addEventListener('click',function(){
    show('');
    post('/api/auth/signout').then(function(){location.replace('/signin')}).catch(function(x){show(x.message)});
  });
  // The pairing page: the server renders the code and QR; here the countdown runs and the page waits for approval.
  var pair=document.querySelector('.pair[data-expires]');
  if(pair){
    var expires=Number(pair.getAttribute('data-expires'));
    var timer=document.getElementById('pair-timer');
    var status=document.getElementById('pair-status');
    var busy=false;
    function tick(){
      var left=Math.max(0,Math.round((expires-Date.now())/1000));
      if(timer)timer.textContent=left>0?'Expires in '+Math.floor(left/60)+':'+('0'+left%60).slice(-2):'Code expired';
      if(left<=0)location.reload();
    }
    function poll(){
      if(busy)return;
      busy=true;
      fetch('/api/auth/pair/poll',{credentials:'same-origin'}).then(function(r){return r.json()}).then(function(j){
        if(j.status==='approved'){
          if(status)status.textContent='Approved. Setting up…';
          return post('/api/auth/pair/claim').then(function(j){location.replace(j.next||'/')});
        }
        if(j.status==='expired')location.reload();
      }).catch(function(){}).then(function(){busy=false});
    }
    tick();setInterval(tick,1000);setInterval(poll,3000);
  }
  // The code page: the resend button counts down from its data-wait seconds.
  var resend=document.getElementById('resend');
  if(resend){
    var wait=Number(resend.getAttribute('data-wait')||0);
    var label=resend.getAttribute('data-label')||'Resend code';
    var tickResend=function(){
      if(wait>0){resend.disabled=true;resend.textContent='Resend code in '+Math.floor(wait/60)+':'+('0'+wait%60).slice(-2);wait--;}
      else{resend.disabled=false;resend.textContent=label;clearInterval(resendTimer);}
    };
    var resendTimer=setInterval(tickResend,1000);tickResend();
  }
  // The code field: digits only, and a complete code is sent without pressing Continue.
  var otp=document.querySelector('input.otp');
  if(otp){otp.addEventListener('input',function(){otp.value=otp.value.replace(/\\D/g,'').slice(0,6)})}
})();
`;
