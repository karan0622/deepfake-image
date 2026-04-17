'use strict';

// ── SVG gradient injection ─────────────────────────────
(function(){
  const s=document.createElementNS('http://www.w3.org/2000/svg','svg');
  s.style.cssText='position:absolute;width:0;height:0;overflow:hidden';
  s.innerHTML=`<defs>
    <linearGradient id="gaugeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#4f8ef7"/><stop offset="100%" stop-color="#9b5de5"/>
    </linearGradient>
    <linearGradient id="gaugeGradFake" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#ff4d6d"/><stop offset="100%" stop-color="#ff8c00"/>
    </linearGradient>
    <linearGradient id="gaugeGradSafe" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#00d26a"/><stop offset="100%" stop-color="#00d4ff"/>
    </linearGradient>
  </defs>`;
  document.body.prepend(s);
})();

// ── DOM ────────────────────────────────────────────────
const $=id=>document.getElementById(id);
const dropZone=$('drop-zone'), fileInput=$('file-input');
const uploadIdle=$('upload-idle'), uploadPreview=$('upload-preview');
const previewImg=$('preview-img'), changeBtn=$('change-btn');
const analyzeBtn=$('analyze-btn'), btnLabel=$('btn-label'), btnSpinner=$('btn-spinner');
const resultsSection=$('results-section');
const resultImg=$('result-img'), elaImg=$('ela-img'), overlayCanvas=$('overlay-canvas');
const gradientImg=$('gradient-img');
const laserBeam=$('laser-beam');
const imgFilename=$('img-filename'), imgDims=$('img-dims');
const verdictBadge=$('verdict-badge'), methodTag=$('method-tag');
const gaugeFill=$('gauge-fill'), gaugePct=$('gauge-pct');
const genaiBar=$('genai-bar'), genaiVal=$('genai-val');
const deepfakeBar=$('deepfake-bar'), deepfakeVal=$('deepfake-val');
const breakdownList=$('breakdown-list'), breakdownSection=$('breakdown-section');
const disclaimerBox=$('disclaimer-box'), disclaimerText=$('disclaimer-text');
const downloadBtn=$('download-btn'), scanAgainBtn=$('scan-again-btn');
const exifFlagsBadge=$('exif-flags-badge'), exifBody=$('exif-body'), exifToggle=$('exif-toggle');
const tabOriginal=$('tab-original'), tabEla=$('tab-ela'), tabGradient=$('tab-gradient');
const elaLegend=$('ela-legend'), gradientLegend=$('gradient-legend');
const historySidebar=$('history-sidebar'), historyOverlay=$('history-overlay');
const historyList=$('history-list'), historyCount=$('history-count');
const historyToggleBtn=$('history-toggle-btn'), historyClose=$('history-close');
const settingsBtn=$('settings-btn'), modalOverlay=$('modal-overlay'), modalClose=$('modal-close');
const apiUserInput=$('api-user-input'), apiSecretInput=$('api-secret-input');
const revealSecret=$('reveal-secret'), saveCredsBtn=$('save-creds-btn'), clearCredsBtn=$('clear-creds-btn');
const apiStatusBadge=$('api-status-badge');
const reportCanvas=$('report-canvas');

// ── State ──────────────────────────────────────────────
let selectedFile=null, imgNaturalW=0, imgNaturalH=0;
let currentElaDataUrl=null, currentGradientDataUrl=null, currentResult=null, currentExif=null;
const scanHistory=[];
const CIRC=2*Math.PI*80;

// ── Credentials ────────────────────────────────────────
const loadCreds=()=>({apiUser:localStorage.getItem('ds_api_user')||'',apiSecret:localStorage.getItem('ds_api_secret')||''});
const saveCreds=(u,s)=>{localStorage.setItem('ds_api_user',u);localStorage.setItem('ds_api_secret',s);};
const clearCreds=()=>{localStorage.removeItem('ds_api_user');localStorage.removeItem('ds_api_secret');};
function updateStatusBadge(){
  const{apiUser,apiSecret}=loadCreds();
  if(apiUser&&apiSecret){apiStatusBadge.classList.add('connected');apiStatusBadge.querySelector('.status-text').textContent='Sightengine API';}
  else{apiStatusBadge.classList.remove('connected');apiStatusBadge.querySelector('.status-text').textContent='Local Mode';}
}
async function init(){
  try{
    const r=await fetch('/status');const d=await r.json();
    if(d.api_configured){apiStatusBadge.classList.add('connected');apiStatusBadge.querySelector('.status-text').textContent='Sightengine API';return;}
  }catch(_){}
  updateStatusBadge();
}
init();

// ── Settings modal ─────────────────────────────────────
settingsBtn.addEventListener('click',()=>{const{apiUser,apiSecret}=loadCreds();apiUserInput.value=apiUser;apiSecretInput.value=apiSecret;modalOverlay.hidden=false;});
modalClose.addEventListener('click',()=>modalOverlay.hidden=true);
modalOverlay.addEventListener('click',e=>{if(e.target===modalOverlay)modalOverlay.hidden=true;});
saveCredsBtn.addEventListener('click',()=>{saveCreds(apiUserInput.value.trim(),apiSecretInput.value.trim());updateStatusBadge();modalOverlay.hidden=true;});
clearCredsBtn.addEventListener('click',()=>{clearCreds();apiUserInput.value='';apiSecretInput.value='';updateStatusBadge();});
revealSecret.addEventListener('click',()=>{const p=apiSecretInput.type==='password';apiSecretInput.type=p?'text':'password';revealSecret.textContent=p?'🙈':'👁';});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!modalOverlay.hidden)modalOverlay.hidden=true;});

// ── History sidebar ────────────────────────────────────
historyToggleBtn.addEventListener('click',()=>{historySidebar.classList.add('open');historyOverlay.classList.add('visible');});
historyClose.addEventListener('click',closeHistory);
historyOverlay.addEventListener('click',closeHistory);
function closeHistory(){historySidebar.classList.remove('open');historyOverlay.classList.remove('visible');}
function addToHistory(file,result){
  const entry={file,result,url:previewImg.src,ts:Date.now()};
  scanHistory.unshift(entry);
  // Update badge
  historyCount.textContent=scanHistory.length;
  historyCount.hidden=false;
  // Rebuild list
  const empty=historyList.querySelector('.history-empty');
  if(empty)empty.remove();
  const item=document.createElement('div');
  item.className='history-item';
  const color=result.verdict==='FAKE'?'#ff4d6d':result.verdict==='LIKELY FAKE'?'#ffa500':'#00d26a';
  item.innerHTML=`<img class="history-thumb" src="${entry.url}" alt="thumb"/>
    <div class="history-info">
      <div class="history-name">${escHtml(file.name)}</div>
      <div class="history-verdict" style="color:${color}">${result.verdict}</div>
      <div class="history-score">${result.confidence_fake}% fake</div>
    </div>`;
  historyList.prepend(item);
}

// ── Upload ─────────────────────────────────────────────
dropZone.addEventListener('click',e=>{if(e.target!==changeBtn)fileInput.click();});
dropZone.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();fileInput.click();}});
fileInput.addEventListener('change',()=>{if(fileInput.files[0])handleFile(fileInput.files[0]);});
changeBtn.addEventListener('click',e=>{e.stopPropagation();fileInput.click();});
dropZone.addEventListener('dragover',e=>{e.preventDefault();dropZone.classList.add('drag-over');});
dropZone.addEventListener('dragleave',()=>dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop',e=>{e.preventDefault();dropZone.classList.remove('drag-over');const f=e.dataTransfer.files[0];if(f&&f.type.startsWith('image/'))handleFile(f);});
function handleFile(file){
  if(file.size>10*1024*1024){alert('Image must be under 10 MB.');return;}
  selectedFile=file;
  const url=URL.createObjectURL(file);
  previewImg.src=url;
  previewImg.onload=()=>{imgNaturalW=previewImg.naturalWidth;imgNaturalH=previewImg.naturalHeight;};
  uploadIdle.hidden=true;uploadPreview.hidden=false;analyzeBtn.disabled=false;
  resultsSection.hidden=true;
}
scanAgainBtn.addEventListener('click',()=>{selectedFile=null;fileInput.value='';uploadIdle.hidden=false;uploadPreview.hidden=true;analyzeBtn.disabled=true;resultsSection.hidden=true;currentElaDataUrl=null;});

// ── Analysis ───────────────────────────────────────────
analyzeBtn.addEventListener('click',runAnalysis);
async function runAnalysis(){
  if(!selectedFile)return;
  btnLabel.hidden=true;btnSpinner.hidden=false;analyzeBtn.disabled=true;
  laserBeam.hidden=false;
  const{apiUser,apiSecret}=loadCreds();
  const hdrs={};
  if(apiUser)hdrs['X-API-User']=apiUser;
  if(apiSecret)hdrs['X-API-Secret']=apiSecret;
  try{
    const fd=new FormData();fd.append('image',selectedFile);
    // Use Promise.allSettled so one failure doesn't kill the whole UI
    const results = await Promise.allSettled([
      fetch('/analyze',{method:'POST',headers:hdrs,body:fd}),
      (async ()=>{const f=new FormData();f.append('image',selectedFile);return fetch('/ela',{method:'POST',body:f});})(),
      (async ()=>{const f=new FormData();f.append('image',selectedFile);return fetch('/metadata',{method:'POST',body:f});})(),
      (async ()=>{const f=new FormData();f.append('image',selectedFile);return fetch('/gradient',{method:'POST',body:f});})(),
    ]);

    // 1. Analyze (Main)
    const mainRes = results[0];
    if(mainRes.status === 'fulfilled' && mainRes.value.ok) {
      const data = await mainRes.value.json();
      currentResult = data;
      renderResults(data);
      addToHistory(selectedFile, data);
    } else {
      const err = mainRes.status === 'fulfilled' ? await mainRes.value.json().catch(()=>({error:'Server error'})) : {error: mainRes.reason};
      throw new Error(err.error || 'Main analysis failed');
    }

    // 2. ELA
    const elaRes = results[1];
    if(elaRes.status === 'fulfilled' && elaRes.value.ok) {
      const elaData = await elaRes.value.json();
      if(elaData.ela_image){currentElaDataUrl=elaData.ela_image;elaImg.src=elaData.ela_image;}
    }

    // 3. Metadata
    const metaRes = results[2];
    if(metaRes.status === 'fulfilled' && metaRes.value.ok) {
      const metaData = await metaRes.value.json();
      currentExif = metaData;
      renderExif(metaData);
    } else {
      exifBody.innerHTML=`<div class="exif-no-data">⚠️ Metadata analysis failed</div>`;
    }

    // 4. Gradient
    const gradRes = results[3];
    if(gradRes.status === 'fulfilled' && gradRes.value.ok) {
      const gradData = await gradRes.value.json();
      currentGradientDataUrl=gradData.heatmap;
      gradientImg.src=gradData.heatmap;
      renderGcm(gradData);
    } else {
      gcmBody.innerHTML=`<div class="gcm-loading">⚠️ Gradient analysis failed</div>`;
    }

  }catch(err){
    console.error(err);
    alert(`Analysis failed: ${err.message}`);
  }
  finally{laserBeam.hidden=true;btnLabel.hidden=false;btnSpinner.hidden=true;analyzeBtn.disabled=false;}
}

// ── ELA tabs ───────────────────────────────────────────
tabOriginal.addEventListener('click',()=>{
  tabOriginal.classList.add('active');tabEla.classList.remove('active');tabGradient.classList.remove('active');
  resultImg.hidden=false;elaImg.hidden=true;gradientImg.hidden=true;
  elaLegend.hidden=true;gradientLegend.hidden=true;
  overlayCanvas.style.display='';
});
tabEla.addEventListener('click',()=>{
  if(!currentElaDataUrl){alert('ELA not available for this image.');return;}
  tabEla.classList.add('active');tabOriginal.classList.remove('active');tabGradient.classList.remove('active');
  resultImg.hidden=true;elaImg.hidden=false;gradientImg.hidden=true;
  elaLegend.hidden=false;gradientLegend.hidden=true;
  overlayCanvas.style.display='none';
});
tabGradient.addEventListener('click',()=>{
  if(!currentGradientDataUrl){alert('Gradient map not available yet.');return;}
  tabGradient.classList.add('active');tabOriginal.classList.remove('active');tabEla.classList.remove('active');
  resultImg.hidden=true;elaImg.hidden=true;gradientImg.hidden=false;
  gradientLegend.hidden=false;elaLegend.hidden=true;
  overlayCanvas.style.display='none';
});

// ── EXIF toggle ────────────────────────────────────────
$('exif-header').addEventListener('click',()=>{
  const open=exifBody.classList.toggle('open');
  exifToggle.classList.toggle('open',open);
});

// ── GCM toggle ─────────────────────────────────────────
const gcmBody=$('gcm-body'), gcmToggle=$('gcm-toggle');
$('gcm-header').addEventListener('click',()=>{
  const open=gcmBody.classList.toggle('open');
  gcmToggle.classList.toggle('open',open);
});

// ── Render GCM ─────────────────────────────────────────
function renderGcm(g){
  const badge=$('gcm-verdict-badge');
  if(g.error||!g.covariance_matrix){
    gcmBody.innerHTML=`<div class="gcm-loading">⚠️ Gradient analysis unavailable: ${escHtml(g.error||'no data')}</div>`;
    gcmBody.classList.add('open');gcmToggle.classList.add('open');
    badge.textContent='Unavailable';badge.className='exif-flags-badge';
    return;
  }
  const C=g.covariance_matrix;
  const ratio=g.eigenvalue_ratio??0;
  const interp=g.interpretation??'—';
  const cls=interp==='AI-generated'?'ai':interp==='Suspicious'?'susp':'real';
  const icon=interp==='AI-generated'?'🤖':interp==='Suspicious'?'⚠️':'✅';
  badge.textContent=`${icon} ${interp}`;
  badge.className=`exif-flags-badge ${cls==='ai'?'danger':cls==='susp'?'':'safe'}`;

  gcmBody.innerHTML=`
  <div class="gcm-grid">
    <!-- Column 1: covariance matrix -->
    <div class="gcm-matrix-wrap">
      <div class="gcm-matrix-label">Covariance Matrix C = (1/N) MᵀM</div>
      <div class="gcm-matrix">
        <div class="gcm-cell">${C[0][0]}</div>
        <div class="gcm-cell">${C[0][1]}</div>
        <div class="gcm-cell">${C[1][0]}</div>
        <div class="gcm-cell">${C[1][1]}</div>
      </div>
      <div class="gcm-formula">
        L = 0.2126·R + 0.7152·G + 0.0722·B<br/>
        Gx, Gy via Sobel kernel<br/>
        M ∈ ℝ<sup>N×2</sup>, N = 256×256 pixels
      </div>
    </div>
    <!-- Column 2: eigenvalues -->
    <div class="gcm-eigen-wrap">
      <div class="gcm-eigen-item">
        <div class="gcm-eigen-label">λ min (minor axis)</div>
        <div class="gcm-eigen-val">${g.eigenvalue_min??'—'}</div>
      </div>
      <div class="gcm-eigen-item">
        <div class="gcm-eigen-label">λ max (major axis)</div>
        <div class="gcm-eigen-val">${g.eigenvalue_max??'—'}</div>
      </div>
      <div class="gcm-ratio-highlight">
        <div class="gcm-ratio-val">${ratio.toFixed(2)}</div>
        <div class="gcm-ratio-label">λ max / λ min &mdash; Eigenvalue Ratio</div>
      </div>
    </div>
    <!-- Column 3: interpretation -->
    <div class="gcm-interp-wrap">
      <div class="gcm-interp-badge ${cls}">${icon} ${escHtml(interp)}</div>
      <div class="gcm-stat-row"><span class="gcm-stat-name">Gradient CV (texture richness)</span><span class="gcm-stat-val">${(g.gradient_cv??0).toFixed(4)}</span></div>
      <div class="gcm-stat-row"><span class="gcm-stat-name">Gradient Mean</span><span class="gcm-stat-val">${(g.gradient_mean??0).toFixed(4)}</span></div>
      <div class="gcm-stat-row"><span class="gcm-stat-name">Gradient Std Dev</span><span class="gcm-stat-val">${(g.gradient_std??0).toFixed(4)}</span></div>
      <div class="gcm-stat-row"><span class="gcm-stat-name">GCM Fake Score</span><span class="gcm-stat-val">${(g.fake_score??0).toFixed(1)}%</span></div>
      <div class="gcm-insight">Real photos have <strong>high eigenvalue ratios</strong> (λ max/λ min &gt; 5) due to diverse edge orientations. AI-generated images show <strong>smooth, uniform gradient fields</strong> &mdash; covariance matrices with low eigenvalue spread &mdash; betraying synthetic pixel statistics.</div>
    </div>
  </div>`;
  gcmBody.classList.add('open');
  gcmToggle.classList.add('open');
}

// ── Render ─────────────────────────────────────────────
function renderResults(data){
  const score=data.confidence_fake??0;
  resultImg.src=previewImg.src;
  resultImg.hidden=false;
  // Always reset to original tab
  elaImg.hidden=true;gradientImg.hidden=true;
  elaLegend.hidden=true;gradientLegend.hidden=true;
  overlayCanvas.style.display='';
  tabOriginal.classList.add('active');
  tabEla.classList.remove('active');
  tabGradient.classList.remove('active');
  // Verdict
  imgFilename.textContent=selectedFile.name;
  imgDims.textContent=imgNaturalW&&imgNaturalH?`${imgNaturalW} × ${imgNaturalH}`:'';
  verdictBadge.textContent=data.verdict??'—';
  verdictBadge.className='verdict-badge';
  if(data.verdict==='FAKE')verdictBadge.classList.add('fake');
  else if(data.verdict==='LIKELY FAKE')verdictBadge.classList.add('likely');
  else if(data.verdict==='REAL')verdictBadge.classList.add('real');
  methodTag.textContent=(data.method??'—')+(data.api_error?' (fallback)':'');
  // Gauge
  renderGauge(score);
  // Bars
  animateBar(genaiBar,data.genai_score??0);
  animateBar(deepfakeBar,data.deepfake_score??0);
  genaiVal.textContent=`${(data.genai_score??0).toFixed(1)}%`;
  deepfakeVal.textContent=`${(data.deepfake_score??0).toFixed(1)}%`;
  // Breakdown
  const bd=data.breakdown??{};const entries=Object.entries(bd).sort((a,b)=>b[1]-a[1]);
  if(entries.length){
    breakdownList.innerHTML='';
    entries.forEach(([name,val])=>{
      const el=document.createElement('div');el.className='breakdown-item';
      el.innerHTML=`<span class="breakdown-name">${escHtml(name.replace(/_/g,' '))}</span>
        <div class="breakdown-bar-wrap"><div class="breakdown-bar" style="width:0" data-target="${val}"></div></div>
        <span class="breakdown-val">${val.toFixed(1)}%</span>`;
      breakdownList.appendChild(el);
    });
    breakdownSection.hidden=false;
    requestAnimationFrame(()=>breakdownList.querySelectorAll('.breakdown-bar').forEach(b=>b.style.width=`${parseFloat(b.dataset.target)}%`));
  }else{breakdownSection.hidden=true;}
  // Disclaimer
  if(data.disclaimer){disclaimerText.textContent=data.disclaimer;disclaimerBox.hidden=false;}else{disclaimerBox.hidden=true;}
  // Canvas overlay
  drawOverlay(data.suspicious_regions??[]);
  // Show
  resultsSection.hidden=false;
  resultsSection.scrollIntoView({behavior:'smooth',block:'start'});
}

function renderExif(meta){
  const flags=meta.red_flags??[];const exif=meta.exif??{};
  // Badge
  if(flags.length){
    exifFlagsBadge.textContent=`🚨 ${flags.length} red flag${flags.length>1?'s':''}`;
    exifFlagsBadge.className='exif-flags-badge danger';
  }else{
    exifFlagsBadge.textContent='✅ Metadata clean';
    exifFlagsBadge.className='exif-flags-badge safe';
  }
  // Body
  let html='';
  if(flags.length){
    html+='<div class="exif-flags-list">'+flags.map(f=>`<div class="exif-flag">🚨 ${escHtml(f)}</div>`).join('')+'</div>';
  }
  const keys=Object.keys(exif);
  if(keys.length){
    html+=`<div class="exif-grid">${keys.map(k=>`<div class="exif-row"><div class="exif-key">${escHtml(k)}</div><div class="exif-val" title="${escHtml(exif[k])}">${escHtml(exif[k])}</div></div>`).join('')}</div>`;
  }else{
    html+=`<div class="exif-no-data">⚠️ No EXIF metadata found — strong indicator of AI generation</div>`;
  }
  exifBody.innerHTML=html;
  // Auto-open if flags exist
  if(flags.length){exifBody.classList.add('open');exifToggle.classList.add('open');}
}

// ── Gauge ──────────────────────────────────────────────
function renderGauge(score){
  const gradId=score>=75?'gaugeGradFake':score<40?'gaugeGradSafe':'gaugeGrad';
  gaugeFill.setAttribute('stroke',`url(#${gradId})`);
  const g=score>=75?'linear-gradient(135deg,#ff4d6d,#ff8c00)':score>=40?'linear-gradient(135deg,#ff8c00,#ffd000)':'linear-gradient(135deg,#00d26a,#00d4ff)';
  Object.assign(gaugePct.style,{background:g,webkitBackgroundClip:'text',webkitTextFillColor:'transparent',backgroundClip:'text'});
  requestAnimationFrame(()=>gaugeFill.style.strokeDashoffset=CIRC*(1-score/100));
  animateCounter(gaugePct,0,Math.round(score),1300);
}
function animateCounter(el,from,to,dur){
  const start=performance.now();
  (function step(now){const p=Math.min((now-start)/dur,1);const e=1-Math.pow(1-p,3);el.textContent=Math.round(from+(to-from)*e);if(p<1)requestAnimationFrame(step);})(start);
}
function animateBar(bar,pct){bar.style.width='0';requestAnimationFrame(()=>bar.style.width=`${Math.min(pct,100)}%`);}

// ── Canvas overlay ─────────────────────────────────────
function drawOverlay(regions){
  const ctx=overlayCanvas.getContext('2d');
  const img=resultImg;
  function draw(){
    overlayCanvas.width=img.offsetWidth;overlayCanvas.height=img.offsetHeight;
    ctx.clearRect(0,0,overlayCanvas.width,overlayCanvas.height);
    if(!regions||!regions.length)return;
    const sx=img.offsetWidth/(imgNaturalW||img.offsetWidth);
    const sy=img.offsetHeight/(imgNaturalH||img.offsetHeight);
    regions.forEach(r=>{
      const x=r.x*sx,y=r.y*sy,w=r.w*sx,h=r.h*sy,conf=r.confidence??50;
      const a=Math.min(0.75,conf/100*0.8+0.1);
      ctx.fillStyle=`rgba(255,77,109,${a*0.15})`;ctx.fillRect(x,y,w,h);
      ctx.strokeStyle=`rgba(255,77,109,${a})`;ctx.lineWidth=2;ctx.strokeRect(x,y,w,h);
      const cs=Math.min(18,w*0.2,h*0.2);ctx.strokeStyle='rgba(255,80,120,1)';ctx.lineWidth=3;
      ctx.beginPath();ctx.moveTo(x,y+cs);ctx.lineTo(x,y);ctx.lineTo(x+cs,y);ctx.stroke();
      ctx.beginPath();ctx.moveTo(x+w-cs,y);ctx.lineTo(x+w,y);ctx.lineTo(x+w,y+cs);ctx.stroke();
      ctx.beginPath();ctx.moveTo(x,y+h-cs);ctx.lineTo(x,y+h);ctx.lineTo(x+cs,y+h);ctx.stroke();
      ctx.beginPath();ctx.moveTo(x+w-cs,y+h);ctx.lineTo(x+w,y+h);ctx.lineTo(x+w,y+h-cs);ctx.stroke();
      if(conf>0){
        const lbl=`${conf.toFixed(0)}% suspicious`;ctx.font='bold 11px Inter,sans-serif';
        const tw=ctx.measureText(lbl).width;const lx=Math.min(x,overlayCanvas.width-tw-10);const ly=y>20?y-6:y+h+16;
        ctx.fillStyle='rgba(255,77,109,0.9)';ctx.fillRect(lx-4,ly-13,tw+8,18);ctx.fillStyle='#fff';ctx.fillText(lbl,lx,ly);
      }
    });
  }
  if(img.complete&&img.naturalWidth)draw();else img.onload=draw;
}

// ── Download Forensic Report ───────────────────────────
downloadBtn.addEventListener('click',generateReport);
async function generateReport(){
  if(!currentResult)return;
  const W=900,H=600;
  reportCanvas.width=W;reportCanvas.height=H;
  const ctx=reportCanvas.getContext('2d');
  // Background
  ctx.fillStyle='#080c14';ctx.fillRect(0,0,W,H);
  // Gradient header strip
  const hg=ctx.createLinearGradient(0,0,W,0);hg.addColorStop(0,'#4f8ef7');hg.addColorStop(1,'#9b5de5');
  ctx.fillStyle=hg;ctx.fillRect(0,0,W,6);
  // Logo
  ctx.fillStyle='#f0f4ff';ctx.font='bold 22px Inter,sans-serif';ctx.fillText('🔬 DeepScan',28,46);
  ctx.fillStyle='#4d5e80';ctx.font='13px Inter,sans-serif';ctx.fillText('Forensic Image Authenticity Report',28,66);
  ctx.fillStyle='#4d5e80';ctx.font='12px monospace';ctx.fillText(new Date().toLocaleString(),W-200,46);
  // Divider
  ctx.strokeStyle='rgba(255,255,255,0.08)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(24,80);ctx.lineTo(W-24,80);ctx.stroke();
  // Image thumbnail
  const thumbW=220,thumbH=160;const imgX=28,imgY=96;
  ctx.fillStyle='#0a0f1c';ctx.roundRect(imgX,imgY,thumbW,thumbH,10);ctx.fill();
  try{
    const src=resultImg.src;
    await new Promise((res,rej)=>{
      const tmp=new Image();tmp.crossOrigin='anonymous';
      tmp.onload=()=>{
        const aspect=tmp.naturalWidth/tmp.naturalHeight;
        let dw=thumbW-8,dh=thumbH-8;
        if(dw/dh>aspect)dw=dh*aspect;else dh=dw/aspect;
        ctx.drawImage(tmp,imgX+4+(thumbW-8-dw)/2,imgY+4+(thumbH-8-dh)/2,dw,dh);
        res();
      };tmp.onerror=res;tmp.src=src;
    });
  }catch(_){}
  // ELA thumbnail
  if(currentElaDataUrl){
    const elaX=28+thumbW+12;
    ctx.fillStyle='#0a0f1c';ctx.roundRect(elaX,imgY,thumbW,thumbH,10);ctx.fill();
    ctx.fillStyle='rgba(0,212,255,0.6)';ctx.font='bold 10px monospace';ctx.fillText('ELA HEATMAP',elaX+8,imgY+16);
    await new Promise(res=>{
      const tmp=new Image();tmp.onload=()=>{ctx.drawImage(tmp,elaX+4,imgY+20,thumbW-8,thumbH-24);res();};tmp.onerror=res;tmp.src=currentElaDataUrl;
    });
  }
  // Verdict & score (right side)
  const rx=28+thumbW*2+28;
  const score=currentResult.confidence_fake??0;
  const vcolor=currentResult.verdict==='FAKE'?'#ff4d6d':currentResult.verdict==='LIKELY FAKE'?'#ffa500':'#00d26a';
  ctx.fillStyle=vcolor;ctx.font='bold 42px Inter,sans-serif';ctx.fillText(`${score}%`,rx,148);
  ctx.fillStyle='#94a3c4';ctx.font='14px Inter,sans-serif';ctx.fillText('confidence fake',rx,168);
  ctx.fillStyle=vcolor;ctx.font='bold 20px Inter,sans-serif';ctx.fillText(currentResult.verdict??'',rx,202);
  ctx.fillStyle='rgba(79,142,247,0.8)';ctx.font='11px Inter,sans-serif';ctx.fillText(currentResult.method??'',rx,222);
  // Scores
  ctx.fillStyle='#94a3c4';ctx.font='12px Inter,sans-serif';
  ctx.fillText(`AI Generation:  ${(currentResult.genai_score??0).toFixed(1)}%`,rx,252);
  ctx.fillText(`Face Deepfake:  ${(currentResult.deepfake_score??0).toFixed(1)}%`,rx,272);
  // EXIF flags
  if(currentExif){
    const flags=currentExif.red_flags??[];
    ctx.fillStyle=flags.length?'#ff4d6d':'#00d26a';ctx.font='bold 12px Inter,sans-serif';
    ctx.fillText(`EXIF Flags: ${flags.length?flags.length+' issues detected':'Clean'}`,rx,302);
  }
  // Generator breakdown
  const bd=Object.entries(currentResult.breakdown??{}).sort((a,b)=>b[1]-a[1]).slice(0,5);
  if(bd.length){
    ctx.fillStyle='#4d5e80';ctx.font='bold 10px monospace';ctx.fillText('GENERATOR FINGERPRINT',28,280);
    bd.forEach(([name,val],i)=>{
      const by=296+i*30,bx=28;
      ctx.fillStyle='#94a3c4';ctx.font='11px monospace';ctx.fillText(name.replace(/_/g,' ').padEnd(18),bx,by+14);
      ctx.fillStyle='rgba(255,255,255,0.06)';ctx.roundRect(bx+140,by+2,200,12,3);ctx.fill();
      const g=ctx.createLinearGradient(bx+140,0,bx+340,0);g.addColorStop(0,'#4f8ef7');g.addColorStop(1,'#9b5de5');
      ctx.fillStyle=g;ctx.roundRect(bx+140,by+2,Math.max(2,val/100*200),12,3);ctx.fill();
      ctx.fillStyle='#f0f4ff';ctx.font='bold 10px monospace';ctx.fillText(`${val.toFixed(1)}%`,bx+348,by+13);
    });
  }
  // Footer
  ctx.fillStyle='rgba(255,255,255,0.06)';ctx.fillRect(0,H-36,W,36);
  ctx.fillStyle='#4d5e80';ctx.font='11px Inter,sans-serif';ctx.fillText('Generated by DeepScan · Powered by Sightengine AI',28,H-13);
  ctx.fillStyle='#4d5e80';ctx.fillText(selectedFile?.name??'',W-300,H-13);
  // Download
  const link=document.createElement('a');
  link.download=`deepscan_report_${(selectedFile?.name||'image').replace(/\.[^.]+$/,'')}.png`;
  link.href=reportCanvas.toDataURL('image/png');
  link.click();
}

// ── Utils ──────────────────────────────────────────────
function escHtml(s){return String(s).replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
