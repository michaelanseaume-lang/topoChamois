'use strict';
const COL = { rouge: '#D6382F', orange: '#EE7B1E', jaune: '#F2C318', vert: '#3E9B4F', bleu: '#2F6FD0', violet: '#7B4BB5', rose: '#E86AA6', noir: '#1E1E1E', blanc: '#F4F4F2', gris: '#8A9199' };
const CN = Object.keys(COL);
const GR = ['4', '5', '6', '7', '8'].flatMap(n => ['a', 'a+', 'b', 'b+', 'c', 'c+'].map(l => n + l));
const ST = [['avue', 'À vue'], ['flash', 'Flash'], ['apres', 'Après travail'], ['travail', 'Travail en cours']]; // meilleur statut enregistré
const SST = [...ST, ['chute', 'Sortie avec chute']]; // statuts d'une session (la chute devient « travail en cours » en fin de session)
const RANK = { avue: 4, flash: 3, apres: 2, travail: 1, chute: 1 }; // à vue > flash > après travail > travail en cours
// Première réalisation d'une voie : statuts grisés ensuite (même règle que sur le serveur)
const blockedFor = (first, ctx) => !first ? [] : ctx === 'session' ? (first === 'avue' || first === 'flash' ? ['avue'] : ['avue', 'flash']) : first === 'avue' ? [] : first === 'flash' ? ['avue'] : ['avue', 'flash'];
const STY = [['tete', 'En tête'], ['moulinette', 'En moulinette']]; // style de grimpe
const styShort = { tete: 'tête', moulinette: 'moulinette' };
const SRANK = { tete: 2, moulinette: 1 }; // à statut égal, l'en-tête passe avant la moulinette
const DONE = ['avue', 'flash', 'apres'];
const ROLES = [['user', 'Grimpeur'], ['opener', 'Ouvreur'], ['admin', 'Admin']];
const S = { trainAsk: false, trainOpen: false, clearOpen: false, bubble: null, notifOpen: false, notifItems: null, notifNew: new Set(), relEdit: null, focus: null, sector: 'all', map: null, monthOpen: {}, offline: false, pending: 0, pendV: new Set(), missing: false, user: null, tab: 'topo', open: null, draft: null, admin: false, auth: 'in', err: '', topo: null, profile: null, club: null, members: null, comments: [], videos: [], zoom: null, ach: null, newAch: null, clubTab: 'champ', fl: [], champ: null, hall: null, newChamp: null };

const e = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ci = g => GR.indexOf(g);
const lbl = s => (SST.find(x => x[0] === s) || [])[1];
// Statut affiché : celui de la session en cours (remis à zéro à chaque session), sinon le meilleur statut enregistré
const styOf = id => (S.topo ? (S.topo.session ? S.topo.sessStyle : S.topo.myStyle) || {} : {})[id];
const stOf = id => (S.topo ? (S.topo.session ? S.topo.sess : S.topo.my)[id] : undefined);
const fg = c => ['jaune', 'blanc', 'orange'].includes(c) ? '#1A1A1A' : '#fff';
const val = id => (document.getElementById(id) || {}).value;
const canEdit = () => S.admin && S.user && ['opener', 'admin'].includes(S.user.role);
const isOpener = () => S.user && ['opener', 'admin'].includes(S.user.role);
const adminPref = () => { try { return localStorage.getItem('ouvreur') === '1'; } catch { return false; } };
const allV = () => S.topo ? S.topo.relais.flatMap(r => r.voies.map(v => ({ ...v, rel: r.num, relId: r.id }))) : [];
const findV = id => allV().find(v => v.id == id);
const dateFr = iso => new Date(iso).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

function toast(m) { const t = document.getElementById('toast'); if (!t) return; t.textContent = m; t.style.display = m ? 'block' : 'none'; }
function sendFile(url, field, file) { // envoi avec progression (les vidéos peuvent être lourdes)
  return new Promise((res, rej) => {
    const fd = new FormData(); fd.append(field, file);
    const x = new XMLHttpRequest(); x.open('POST', url); x.withCredentials = true;
    x.upload.onprogress = ev => { if (ev.lengthComputable) toast(`Envoi… ${Math.round(ev.loaded / ev.total * 100)} %`); };
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch { }
      if (x.status < 300) res(d); else rej(new Error(x.status === 413 ? 'Fichier trop volumineux pour le serveur' : d.error || 'Échec de l’envoi'));
    };
    x.onerror = () => rej(new Error('Échec de l’envoi (connexion interrompue ou fichier trop volumineux)'));
    toast('Envoi… 0 %'); x.send(fd);
  });
}

/* ---------- Hors ligne d'abord : réseau, copies locales, file d'actions ---------- */
class Offline extends Error { constructor(m = 'Pas de réseau : cette action nécessite une connexion.') { super(m); } }
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const clone = o => (o === undefined || o === null ? o : JSON.parse(JSON.stringify(o)));
let netDownUntil = 0, seqN = 0, loadSeq = 0, syncing = false, lastPrefetch = 0, installEvt = null;

async function api(method, url, body) { // réseau uniquement. Un échec réseau = Offline (on évite alors de réessayer pendant 15 s)
  if (Date.now() < netDownUntil || navigator.onLine === false) { S.offline = true; throw new Offline(); }
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 7000);
  let r;
  try { r = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store', signal: ctl.signal, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); }
  catch { netDownUntil = Date.now() + 15000; S.offline = true; throw new Offline(); }
  finally { clearTimeout(timer); }
  S.offline = false;
  let d = {}; try { d = await r.json(); } catch { }
  if (r.status === 401 && S.user) { S.user = null; render(); }
  if (!r.ok) { const er = new Error(d.error || 'Erreur'); er.status = r.status; throw er; }
  return d;
}
async function cachedGet(key, url) { // réseau d'abord ; sans réseau, dernière copie enregistrée sur le téléphone
  try { const d = await api('GET', url); TopoDB.put('kv', key, d); return d; }
  catch (er) { if (!(er instanceof Offline)) throw er; const c = await TopoDB.get('kv', key); if (c === undefined) throw er; return clone(c); }
}
const queueItems = async () => (await TopoDB.all('queue')).sort((a, b) => a.seq - b.seq);
async function refreshPending() {
  const q = S.user ? (await queueItems()).filter(x => x.uid === S.user.id) : [];
  S.pending = q.length; S.pendV = new Set(q.filter(x => x.voieId).map(x => x.voieId));
}
function relNum(id) { if (S.topo) for (const r of S.topo.relais) if (r.voies.some(x => x.id == id)) return r.num; return null; }
function rawVoie(id) { if (S.topo) for (const r of S.topo.relais) for (const v of r.voies) if (v.id == id) return v; return null; }

// Applique une action sur l'affichage, sans attendre le serveur (les points et succès restent calculés par le serveur)
function applyLocal(a) {
  const t = S.topo, p = S.profile, v = a.voieId ? rawVoie(a.voieId) : null;
  if (!t) return;
  if (a.voieId && !v) return;
  if (!t.sess) t.sess = {};
  if (!t.first) t.first = {};
  if (!t.sessStyle) t.sessStyle = {};
  if (!t.myStyle) t.myStyle = {};
  switch (a.type) {
    case 'status':
      if (t.session) { // pendant une session : statut de la session uniquement
        if (a.status) t.sess[v.id] = a.status; else { delete t.sess[v.id]; delete t.sessStyle[v.id]; }
        if (p && p.session) {
          const rows = p.session.asc, i = rows.map(x => x._v).lastIndexOf(v.id);
          if (!a.status) p.session.asc = rows.filter(x => x._v !== v.id);
          else if (i >= 0) rows[i].status = a.status;
          else rows.push({ grade: v.grade, color: v.color, status: a.status, _v: v.id, voie_id: v.id, rel: relNum(v.id) });
        }
      } else if (a.status) { if (a.status !== 'chute') { t.my[v.id] = a.status; if (!t.first[v.id]) t.first[v.id] = a.status; } } // hors session : correction du meilleur statut (aucun point)
      else { delete t.my[v.id]; delete t.myStyle[v.id]; delete t.first[v.id]; }
      break;
    case 'style':
      if (t.session) {
        if (!t.sess[v.id]) break;
        if (a.style) t.sessStyle[v.id] = a.style; else delete t.sessStyle[v.id];
        if (p && p.session) p.session.asc.forEach(x => { if (x._v === v.id) x.style = a.style || null; });
      } else if (t.my[v.id]) { if (a.style) t.myStyle[v.id] = a.style; else delete t.myStyle[v.id]; }
      break;
    case 'tries': t.tries[v.id] = Math.max(0, Math.min(99, Number(a.tries) || 0)); break;
    case 'repeat': if (t.session && DONE.includes(t.sess[v.id]) && p && p.session) p.session.asc.push({ grade: v.grade, color: v.color, status: t.sess[v.id], style: t.sessStyle[v.id] || null, _v: v.id, voie_id: v.id, rel: relNum(v.id) }); break;
    case 'validate':
      if (v.vme) { v.vme = false; v.validations = Math.max(0, v.validations - 1); }
      else {
        v.vme = true; v.validations++;
        const c = v.contests.find(x => x.me); if (c) { c.me = false; c.n--; c.voters = (c.voters || []).filter(p => p !== S.user.pseudo); }
      }
      v.contests = v.contests.filter(x => x.n > 0); break;
    case 'contest': {
      const cur = v.contests.find(x => x.me);
      if (cur) { cur.me = false; cur.n--; cur.voters = (cur.voters || []).filter(p => p !== S.user.pseudo); }
      if (!cur || cur.grade !== a.grade) {
        let c = v.contests.find(x => x.grade === a.grade); if (!c) { c = { grade: a.grade, n: 0, me: false, voters: [] }; v.contests.push(c); }
        c.n++; c.me = true; c.voters = [...(c.voters || []), S.user.pseudo].sort((x, y) => x.localeCompare(y, 'fr')); if (v.vme) { v.vme = false; v.validations = Math.max(0, v.validations - 1); }
      }
      v.contests = v.contests.filter(x => x.n > 0); break;
    }
    case 'comment': if (S.open == a.voieId && S.comments) S.comments.push({ id: 'local-' + a.id, pseudo: S.user.pseudo, text: a.text, created_at: a.at, mine: true }); break;
    case 'session_start': t.session = { id: 'local' }; t.sess = {}; if (p) p.session = { id: 'local', started: a.at, asc: [] }; break;
    case 'session_end':
      if (t.session) for (const [vid, st] of Object.entries(t.sess)) { // fusion : le meilleur statut ne baisse jamais (à statut égal, l'en-tête passe avant la moulinette)
        const m = st === 'chute' ? 'travail' : st, cur = t.my[vid], sty = t.sessStyle[vid];
        if (!cur || RANK[m] > RANK[cur]) { t.my[vid] = m; if (sty) t.myStyle[vid] = sty; else delete t.myStyle[vid]; }
        else if (RANK[m] === RANK[cur] && (SRANK[sty] || 0) > (SRANK[t.myStyle[vid]] || 0)) t.myStyle[vid] = sty;
      }
      if (t.session) for (const [vid, st] of Object.entries(t.sess)) if (!t.first[vid]) t.first[vid] = st; // première réalisation notée à la fin de la session
      t.session = null; t.sess = {}; t.sessStyle = {};
      if (p && p.session) { if (p.session.asc.length) p.sessions.unshift({ id: 'local-' + a.id, started: p.session.started, ended: a.at, asc: p.session.asc }); p.session = null; }
      break;
  }
}
async function replay() { for (const a of (await queueItems()).filter(x => x.uid === S.user.id)) applyLocal(a); }

// Toute action du grimpeur : 1) enregistrée sur le téléphone (survit à un redémarrage) 2) affichée tout de suite 3) envoyée dès que possible
async function act(a) {
  const item = { id: uuid(), uid: S.user.id, at: new Date().toISOString(), seq: Date.now() * 1000 + (seqN++ % 1000), ...a };
  await TopoDB.put('queue', item.id, item);
  applyLocal(item);
  await refreshPending(); render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.ready.then(r => r.sync && r.sync.register('topo-sync')).catch(() => { }); // Background Sync (si pris en charge)
  syncNow();
}
async function syncNow() { // renvoie le nombre d'actions traitées par le serveur
  if (syncing || !S.user) return 0;
  syncing = true;
  let done = 0; const refused = [];
  try {
    const items = (await queueItems()).filter(x => x.uid === S.user.id);
    for (let i = 0; i < items.length; i += 50) {
      const { results } = await api('POST', '/api/sync', { actions: items.slice(i, i + 50).map(({ seq, ...x }) => x) });
      for (const x of results) {
        if (x.status === 'wrong_user' || x.status === 'error') continue; // on garde l'action et on réessaiera
        if (x.status === 'rejected') refused.push(x.error || 'refusée'); else done++;
        await TopoDB.del('queue', x.id); // confirmée par le serveur : retirée de la file
      }
    }
  } catch (er) { if (!(er instanceof Offline) && er.status !== 401) console.warn(er); }
  finally { syncing = false; }
  if (done || refused.length) {
    await refreshPending();
    if (done) { toast(`✓ ${done} action${done > 1 ? 's' : ''} synchronisée${done > 1 ? 's' : ''}`); setTimeout(() => toast(''), 2500); }
    if (refused.length) alert(`${refused.length} action(s) refusée(s) par le serveur : ${[...new Set(refused)].join(', ')}.`);
    await load(); // données officielles : points, succès, classement
  } else { await refreshPending(); render(); }
  return done + refused.length;
}
async function recover() { netDownUntil = 0; const n = await syncNow(); if (!n && S.user) await load(); }

async function hydrate() { // affiche tout de suite les dernières données enregistrées sur le téléphone
  const [topo, profile, club, champ, hall, ach] = await Promise.all(['topo', 'profile', 'club', 'champ', 'hall', 'ach'].map(async k => clone(await TopoDB.get('kv', k))));
  Object.assign(S, { topo: topo || null, profile: profile || null, club: club || null, champ: champ || null, hall: hall || null, ach: ach || null });
  await refreshPending();
  if (S.topo) await replay();
}
async function load() {
  const my = ++loadSeq, t = S.tab, N = { missing: false };
  try { N.topo = await cachedGet('topo', '/api/topo'); }
  catch (er) { if (!(er instanceof Offline)) throw er; S.missing = true; return render(); }
  const fresh = !S.offline;
  const get = async (k, u) => { try { return await cachedGet(k, u); } catch (er) { if (er instanceof Offline) { N.missing = true; return null; } throw er; } };
  if (t === 'succes') N.ach = await get('ach', '/api/achievements');
  if (t === 'profil' || t === 'session') N.profile = await get('profile', '/api/profile');
  else N.profile = clone(await TopoDB.get('kv', 'profile')) || null;
  if (t === 'club') {
    N.club = await get('club', '/api/club'); N.champ = await get('champ', '/api/championship'); N.hall = await get('hall', '/api/hall');
    N.members = S.user.role === 'admin' ? ((await get('members', '/api/users')) || {}).users || null : null;
  }
  if (my !== loadSeq) return; // une version plus récente du chargement a pris la main
  Object.assign(S, N);
  if (fresh) { if (S.topo.ach.length) S.newAch = S.topo.ach; if (S.topo.champ.length) S.newChamp = S.topo.champ; } // popups : seulement avec des données du serveur
  if (S.open && !rawVoie(S.open)) { S.open = null; S.draft = null; }
  await replay(); await refreshPending(); render();
  if (S.open) await refreshSheet();
  if (fresh) prefetchIdle();
}
async function refreshSheet() { // commentaires (copie locale si hors ligne) et vidéos (réseau uniquement)
  const id = S.open; if (!id) return;
  try { const c = await cachedGet(`comments:${id}`, `/api/voies/${id}/comments`); if (S.open !== id) return; S.comments = c.comments; }
  catch (er) { if (!(er instanceof Offline)) throw er; if (S.open === id) S.comments = []; }
  (await queueItems()).filter(x => x.uid === S.user.id && x.type === 'comment' && x.voieId == id).forEach(x => applyLocal(x));
  try { const v = await api('GET', `/api/voies/${id}/videos`); if (S.open === id) S.videos = v.videos; } catch (er) { if (!(er instanceof Offline)) console.warn(er); }
  if (S.open === id) render();
}
async function prefetchIdle() { // en arrière-plan, quand le réseau est là : prépare les autres onglets pour le hors-ligne
  if (Date.now() - lastPrefetch < 10 * 60000) return; lastPrefetch = Date.now();
  for (const [k, u] of [['profile', '/api/profile'], ['club', '/api/club'], ['champ', '/api/championship'], ['hall', '/api/hall'], ['ach', '/api/achievements']]) { try { await cachedGet(k, u); } catch { return; } }
}
async function downloadWall() { // bouton « Télécharger le mur » : données, commentaires et photos des relais
  try {
    toast('Téléchargement du mur…');
    lastPrefetch = 0; await prefetchIdle();
    const voies = allV(); let i = 0;
    const worker = async () => { while (i < voies.length) { const v = voies[i++]; await cachedGet(`comments:${v.id}`, `/api/voies/${v.id}/comments`); toast(`Téléchargement… ${Math.round(i / voies.length * 90)} %`); } };
    await Promise.all([worker(), worker(), worker()]);
    for (const r of S.topo.relais) if (r.photo) { await fetch(r.photo, { credentials: 'same-origin' }).catch(() => { }); }
    await TopoDB.put('kv', 'downloadedAt', new Date().toISOString());
    toast('✓ Mur enregistré pour le hors-ligne'); setTimeout(() => toast(''), 3000);
  } catch (er) { toast(''); alert(er instanceof Offline ? 'Pas de réseau : réessayez quand la connexion revient.' : er.message); }
  await render();
}

/* ---------- Vues ---------- */
function wheel(sel) {
  const n = CN.length;
  return `<div class="wheel">${CN.map((c, i) => {
    const a = i / n * 6.283 - 1.57;
    return `<button class="sw ${sel === c ? 'on' : ''}" title="${c}" aria-label="${c}" data-act="setc" data-v="${c}" style="background:${COL[c]};left:${85 + 68 * Math.cos(a)}px;top:${85 + 68 * Math.sin(a)}px"></button>`;
  }).join('')}<div class="mut" style="position:absolute;inset:0;display:grid;place-items:center;text-align:center;pointer-events:none">${sel || 'couleur'}</div></div>`;
}

function voieRow(v) {
  const m = stOf(v.id);
  return `<button class="v${S.focus === v.id ? ' hl' : ''}" data-act="open" data-v="${v.id}"><span class="dot" style="background:${COL[v.color]}"></span><b>${v.grade}</b><span class="n">${e(v.name || v.color[0].toUpperCase() + v.color.slice(1))}${v.setter ? ' · ' + e(v.setter) : ''}${v.grade === 'NC' ? ` · ${votesN(v)} vote${votesN(v) > 1 ? 's' : ''}` : ''}${v.videos ? ' · 🎥 ' + v.videos : ''}</span><span class="pts" title="Points de la voie">${S.pendV.has(v.id) ? '⏳' : v.scored ? '✓' : '⭐ ' + v.pts}</span>${m ? `<span class="st ${m}">${lbl(m)}${styOf(v.id) ? ' · ' + styShort[styOf(v.id)] : ''}</span>` : `<span class="mut">${v.pct}%</span>`}</button>`;
}

function photoBlock(r) {
  const can = canEdit() || r.photo_mine;
  return `${r.photo ? `<img class="rph" src="${r.photo}" alt="Photo du relais ${r.num}" loading="lazy" data-act="zoom" data-v="${r.photo}">` : ''}<div class="rup"><label class="chip">${r.photo ? '📷 Changer la photo' : '📷 Ajouter une photo du relais'}<input type="file" accept="image/*" class="vh" data-up="photo" data-id="${r.id}"></label>${r.photo && can ? `<button class="chip" data-act="delphoto" data-v="${r.id}">Supprimer la photo</button>` : ''}</div>`;
}

function sessionBar() {
  const t = S.topo;
  return t.session
    ? `<div class="sessbar on"><span>🧗 <b>Session en cours</b> · ${Object.keys(t.sess).length} voie(s) notée(s) · statuts remis à zéro</span><span><button class="chip" data-act="train">💡 Séance suggérée</button> <button class="chip" data-act="endsess">Terminer</button></span></div>`
    : `<div class="sessbar"><span class="mut">Démarrer une nouvelle session</span><button class="chip" data-act="startsess">▶ Démarrer une session</button></div>`;
}

// ---- Carte du mur (vue du dessus) : chaque secteur regroupe 3 relais (secteur 1 = relais 1 à 3, secteur 2 = relais 4 à 6…) ----
const sectorOf = num => Math.ceil(num / 3);
const lvlOf = g => (g === 'NC' ? 'NC' : g[0]); // niveau de filtre d'une voie (NC = voie non cotée)
const votesN = v => v.contests.reduce((a, c) => a + c.n, 0);
async function loadMap() { // lit public/carteMur.svg : seuls les tracés (attribut d) sont repris, le reste du fichier est ignoré
  try {
    const doc = new DOMParser().parseFromString(await (await fetch('/carteMur.svg')).text(), 'image/svg+xml');
    const sectors = [...doc.querySelectorAll('path[id^="secteur"]')].map(p => ({ n: Number(p.id.replace('secteur', '')), d: p.getAttribute('d') })).filter(x => x.n >= 1 && x.d).sort((a, b) => a.n - b.n);
    const base = [...doc.querySelectorAll('path')].filter(p => !/^secteur\d+$/.test(p.id)).map(p => p.getAttribute('d')).filter(Boolean);
    if (!sectors.length) return;
    let vb = doc.documentElement.getAttribute('viewBox') || '0 0 317.5 238.125';
    try { // recadre sur le mur et repère le centre de chaque secteur pour son numéro
      const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('style', 'position:absolute;width:0;height:0;visibility:hidden'); document.body.appendChild(svg);
      const box = d => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.appendChild(p); return p.getBBox(); };
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const d of [...base, ...sectors.map(x => x.d)]) { const b = box(d); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height); }
      for (const sc of sectors) { const b = box(sc.d); if (b.width >= 10 && b.height >= 8) { sc.lx = +(b.x + b.width / 2).toFixed(1); sc.ly = +(b.y + b.height / 2).toFixed(1); } }
      svg.remove();
      if (isFinite(x0) && x1 > x0 && y1 > y0) vb = `${(x0 - 2).toFixed(1)} ${(y0 - 2).toFixed(1)} ${(x1 - x0 + 4).toFixed(1)} ${(y1 - y0 + 4).toFixed(1)}`;
    } catch { /* navigateur sans getBBox : on garde le cadrage du fichier, sans numéros */ }
    S.map = { vb, base, sectors };
    if (S.user) render();
  } catch { /* carte indisponible : les boutons de secteur suffisent */ }
}
function wallMap() {
  const m = S.map, sel = S.sector;
  if (!m) return '';
  const on = n => sel === 'all' || sel === n;
  return `<svg class="wallmap" viewBox="${m.vb}" role="group" aria-label="Carte du mur vue du dessus : choisissez un secteur"><g class="wm-base">${m.base.map(d => `<path d="${e(d)}"/>`).join('')}</g>${m.sectors.map(sc => `<path class="wm-sec ${on(sc.n) ? 'on' : ''}" d="${e(sc.d)}" data-act="sector" data-v="${sc.n}" tabindex="0" role="button" aria-pressed="${on(sc.n)}" aria-label="Secteur ${sc.n}, relais ${sc.n * 3 - 2} à ${sc.n * 3}"><title>Secteur ${sc.n} · relais ${sc.n * 3 - 2} à ${sc.n * 3}</title></path>`).join('')}${m.sectors.filter(sc => sc.lx !== undefined).map(sc => `<text class="wm-lbl ${on(sc.n) ? 'on' : ''}" x="${sc.lx}" y="${sc.ly}">${sc.n}</text>`).join('')}</svg>`;
}
function mapBox() {
  const sel = S.sector, on = n => sel === 'all' || sel === n;
  const chips = Array.from({ length: 10 }, (_, i) => i + 1).map(n => `<button class="chip ${on(n) ? 'on' : ''}" data-act="sector" data-v="${n}" aria-pressed="${on(n)}" title="Relais ${n * 3 - 2} à ${n * 3}">${n}</button>`).join('');
  return `<div class="box mapbox">${wallMap()}<div class="bar" role="group" aria-label="Choisir un secteur" style="margin:8px 0 0"><span class="mut">Secteur</span>${chips}<button class="chip ${sel === 'all' ? 'on' : ''}" data-act="sector" data-v="all" aria-pressed="${sel === 'all'}">Tout afficher</button></div></div>`;
}
function sectorTitle() {
  const sel = S.sector;
  if (sel === null) return '<p class="mut">👆 Touchez un secteur sur la carte (ou son numéro) pour afficher ses relais.</p>';
  return `<div class="row" style="align-items:center;margin:4px 0 10px"><h3 style="flex:1">${sel === 'all' ? 'Tous les relais' : `Secteur ${sel} · relais ${sel * 3 - 2} à ${sel * 3}`}</h3><button class="chip" data-act="sector" data-v="${sel}">Masquer</button></div>`;
}

function topo() {
  const lv = S.fl, sel = S.sector;
  const inSector = r => sel === 'all' || (typeof sel === 'number' && sectorOf(r.num) === sel); // par défaut (aucun secteur choisi), aucun relais n'est affiché
  const rs = S.topo.relais.filter(inSector).map(r => ({ ...r, voies: lv.length ? r.voies.filter(v => lv.includes(lvlOf(v.grade))) : r.voies })).filter(r => !lv.length || r.voies.length);
  const emptyMsg = !S.topo.relais.length ? 'Le mur est vide.' + (isOpener() ? ' Activez le mode ouvreur pour ajouter un relais.' : '') : !S.topo.relais.some(inSector) ? 'Aucun relais dans ce secteur pour le moment.' : 'Aucune voie dans ces niveaux.';
  return `${sessionBar()}${mapBox()}<div class="bar" role="group" aria-label="Filtrer par niveau"><button class="chip ${lv.length ? '' : 'on'}" data-act="fl" data-v="">Tous</button>${['4', '5', '6', '7', '8', 'NC'].map(n => `<button class="chip ${lv.includes(n) ? 'on' : ''}" data-act="fl" data-v="${n}" aria-pressed="${lv.includes(n)}">${n}</button>`).join('')}${canEdit() ? `<button class="btn" style="margin-left:auto" data-act="addrel">+ Relais</button>${S.user.role === 'admin' ? `<button class="btn del" data-act="clearall">🗑️ Effacer toutes les voies</button>` : ''}` : ''}</div>
  ${sectorTitle()}<div class="grid">${rs.map(r => `<section class="rel"><header><h3>Relais ${r.num}</h3>${canEdit() ? `<button class="chip" data-act="editrel" data-v="${r.id}" data-n="${r.num}" aria-label="Modifier le numéro du relais ${r.num}">✏️ N°</button><button class="btn del" style="padding:4px 10px;font-size:12px" data-act="delrel" data-v="${r.id}">Supprimer</button>` : ''}</header>${photoBlock(r)}${r.voies.map(voieRow).join('') || '<p class="mut" style="padding:0 14px">Aucune voie.</p>'}${canEdit() ? `<button class="add" data-act="addvoie" data-v="${r.id}">+ Ajouter une voie</button>` : ''}</section>`).join('')}</div>${rs.length || sel === null ? '' : `<p class="mut">${emptyMsg}</p>`}`;
}

function sheet() {
  const d = S.draft;
  const v = d ? { ...d } : findV(S.open);
  if (!v) return '';
  const m = stOf(v.id), inSess = !!S.topo.session, best = S.topo.my[v.id], sty = styOf(v.id), bestSty = (S.topo.myStyle || {})[v.id], first = (S.topo.first || {})[v.id], blk = blockedFor(first, inSess ? 'session' : 'best');
  const rel = v.rel;
  const body = d
    ? `<div class="sb"><h3>${d.id ? 'Modifier la voie' : 'Nouvelle voie'}</h3>${wheel(d.color)}<select id="egrade" aria-label="Cotation"><option value="NC" ${d.grade === 'NC' ? 'selected' : ''}>Non cotée (le club vote)</option>${GR.map(c => `<option ${c === d.grade ? 'selected' : ''}>${c}</option>`).join('')}</select><div class="row" style="margin-top:8px"><input type="text" id="ename" placeholder="Nom de la voie (facultatif)" maxlength="40" value="${e(d.name)}"><input type="text" id="esetter" placeholder="Ouvreur" maxlength="30" value="${e(d.setter)}"></div>${tagsForm(d)}<div class="row" style="margin-top:10px"><button class="btn" data-act="saveedit">Enregistrer</button><button class="btn sec" data-act="canceledit">Annuler</button>${d.id ? `<button class="btn del" data-act="delvoie" style="margin-left:auto">Supprimer</button>` : ''}</div></div>`
    : `<div class="sb"><div class="row" style="align-items:center"><span class="mut" style="flex:1">Ouverte par <b style="color:var(--ink)">${e(v.setter || '—')}</b></span>${canEdit() ? `<button class="btn sec" data-act="edit">Modifier</button>` : ''}</div></div>
  ${tagsBlock(v)}<div class="sb"><h3>${inSess ? 'Statut de cette session' : 'Mon meilleur statut'}</h3>${inSess && best ? `<p class="mut" style="margin:0 0 8px">Meilleur statut enregistré : <b style="color:var(--ink)">${lbl(best)}${bestSty ? ' (' + styShort[bestSty] + ')' : ''}</b>. Il ne baisse jamais, même après une chute.</p>` : ''}<div class="sts">${(inSess ? SST : ST).map(s => { const off = blk.includes(s[0]) && m !== s[0]; return `<button class="chip ${m === s[0] ? 'on' : ''}" data-act="stat" data-v="${s[0]}"${off ? ' disabled aria-disabled="true" title="Impossible : la première réalisation de cette voie compte"' : ''}>${s[1]}</button>`; }).join('')}</div>${blk.length ? `<p class="mut" style="margin:8px 0 0">🔒 ${blk.map(k => '« ' + lbl(k) + ' »').join(' et ')} grisé${blk.length > 1 ? 's' : ''} : c’est la première réalisation de cette voie qui compte (« ${lbl(first)} »).</p>` : ''}${m ? `<div class="sts" style="margin-top:8px;align-items:center" role="group" aria-label="Style de grimpe"><span class="mut">Style :</span>${STY.map(([k, l]) => `<button class="chip ${sty === k ? 'on' : ''}" data-act="style" data-v="${k}" aria-pressed="${sty === k}">${l}</button>`).join('')}</div>` : ''}${!inSess ? '<p class="mut" style="margin:8px 0 0">Démarrer une nouvelle session. <button class="chip" data-act="startsess">▶ démarrer une session</button></p>' : ''}${S.pendV.has(v.id) ? '<p class="mut" style="margin:8px 0 0">⏳ Enregistré sur le téléphone, en attente de synchronisation.</p>' : ''}${['travail', 'apres', 'chute'].includes(m) ? `<div class="row" style="align-items:center;margin-top:8px"><span class="mut" style="flex:1">Essais : <b style="color:var(--ink)">${S.topo.tries[v.id] || 0}</b></span><button class="chip" data-act="tries" data-v="-1" aria-label="Un essai de moins">−</button><button class="chip" data-act="tries" data-v="1">+1 essai</button></div>` : ''}${S.topo.session ? `<p class="mut" style="margin:8px 0 0">Session en cours : ce statut ne vaut que pour aujourd’hui.${DONE.includes(m) ? ` <button class="chip" data-act="repeat">+ Refaite pendant la session</button>` : ''}</p>` : ''}</div>
  <div class="sb"><h3>Réussite du club</h3><div class="meter"><i style="width:${v.pct}%"></i></div><span class="mut">${v.pct} % des grimpeurs ont réalisé cette voie</span></div>
  <div class="sb"><h3>Points du championnat</h3>${!inSess ? '<p class="mut" style="margin:0">Hors session, cette voie ne rapporte aucun point. <button class="chip" data-act="startsess">▶ Démarrer une session</button> pour la marquer.</p>' : v.scored ? '<p class="mut" style="margin:0">Déjà marquée aujourd’hui ✓ — elle rapportera de nouveau des points dans une prochaine session (une fois par jour).</p>' : `<p style="margin:0"><b>${v.pts} pts</b> <span class="mut">· base ${v.base} × ${String(v.coef).replace('.', ',')} (${v.climbers} réussite${v.climbers > 1 ? 's' : ''}) · +20 % si réussie du premier coup · points à chaque nouvelle session</span></p>`}</div>
  ${v.grade === 'NC' ? votePanel(v) : `<div class="sb"><h3>Cotation</h3><button class="chip ${v.vme ? 'on' : ''}" data-act="valid">✓ Cotation validée · ${v.validations}</button></div>
  <div class="sb"><h3>Cotation contestée ?</h3>${v.contests.map(c => `<div class="row" style="align-items:center;margin-bottom:6px"><span style="flex:1"><b>${c.grade}</b> <span class="mut">· ${c.n} pers.</span></span><button class="chip ${c.me ? 'on' : ''}" data-act="vote" data-v="${c.grade}">D’accord</button></div>`).join('')}<div class="row" style="margin-top:8px"><select id="pcot">${GR.filter(c => c !== v.grade).map(c => `<option>${c}</option>`).join('')}</select><button class="btn sec" style="white-space:nowrap" data-act="contest">Proposer</button></div></div>`}
  <div class="sb"><h3>Vidéos</h3>${S.videos.map(x => `<div style="margin-bottom:12px"><video controls playsinline preload="metadata" src="${x.url}" style="width:100%;max-height:60vh;border-radius:10px;background:#000"></video><div class="row" style="align-items:center"><span class="mut" style="flex:1">${e(x.pseudo)} · ${new Date(x.created_at).toLocaleDateString('fr-FR')}</span>${x.mine || isOpener() ? `<button class="chip" data-act="delvideo" data-v="${x.id}">Supprimer</button>` : ''}</div></div>`).join('') || '<p class="mut">Aucune vidéo pour cette voie.</p>'}${S.offline ? '<p class="mut">Les vidéos nécessitent une connexion.</p>' : ''}<label class="chip">🎥 Ajouter une vidéo de ma réalisation<input type="file" accept="video/*" class="vh" data-up="video" data-id="${v.id}"></label></div>
  <div class="sb"><h3>Commentaires</h3>${S.comments.map(c => `<p class="cm"><b>${e(c.pseudo)}</b> <small>${new Date(c.created_at).toLocaleDateString('fr-FR')}</small>${c.mine || S.user.role === 'admin' ? ` <button class="chip" style="padding:1px 8px;font-size:12px" data-act="delcomment" data-v="${c.id}">Supprimer</button>` : ''}<br>${e(c.text)}</p>`).join('') || '<p class="mut">Aucun commentaire. Donnez votre bêta.</p>'}<div class="row"><input type="text" id="cm" placeholder="Votre commentaire" maxlength="500"><button class="btn" data-act="comment">Publier</button></div></div>`;
  return `<div class="ov" data-act="close"><div class="sheet" role="dialog" aria-label="Voie">
  <div class="sh" style="background:${COL[v.color]};color:${fg(v.color)}"><div style="flex:1"><div style="opacity:.8">Relais ${rel}</div><h2>${v.grade}</h2><div>${e(v.name || 'Voie sans nom')}${v.grade === 'NC' ? ' · voie non cotée' : ''}</div></div><button class="pill" style="color:inherit;border-color:currentColor" data-act="close">Fermer</button></div>${body}</div></div>`;
}

function sessionChips(list) { // chaque voie indique son relais et renvoie vers la voie dans le topo (plusieurs voies peuvent avoir la même couleur et la même cotation)
  return list.map(x => {
    const inner = `<span class="dot" style="width:12px;height:12px;background:${COL[x.color]}"></span>${x.grade}${x.rel ? ` <span class="mut">· R${x.rel}</span>` : ''}${x.style ? ` <span class="mut">· ${styShort[x.style]}</span>` : ''}`;
    return x.voie_id && x.rel ? `<button class="chip" style="display:inline-flex;gap:6px;align-items:center" data-act="gotovoie" data-v="${x.voie_id}" title="Voir cette voie dans le topo (relais ${x.rel})">${inner}</button>`
      : `<span class="chip" style="display:inline-flex;gap:6px;align-items:center;opacity:.6" title="Cette voie a été supprimée du topo">${inner}</span>`;
  }).join('');
}
// Les voies d'une session, rangées par statut
const catHtml = rows => SST.map(([k, label]) => {
  const r = rows.filter(x => x.status === k);
  return r.length ? `<div style="margin-top:10px"><div class="mut"><b style="color:var(--ink)">${label}</b> · ${r.length}</div><div class="sts" style="margin-top:4px">${sessionChips(r)}</div></div>` : '';
}).join('');
const monthKey = iso => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const monthLabel = k => new Date(+k.slice(0, 4), +k.slice(5) - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
function sessionsChart(list) { // nombre de sessions par mois, sur les 12 derniers mois
  const now = new Date(), months = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
  const n = Object.fromEntries(months.map(m => [m, 0])); list.forEach(s => { const k = monthKey(s.started); if (k in n) n[k]++; });
  const max = Math.max(1, ...Object.values(n)), W = 312, H = 120, bw = 18, slot = W / 12, base = H - 16, top = 16;
  const bars = months.map((m, i) => {
    const h = Math.round(n[m] / max * (base - top)), x = i * slot + (slot - bw) / 2, cx = i * slot + slot / 2;
    const lab = new Date(+m.slice(0, 4), +m.slice(5) - 1, 1).toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '');
    return `${n[m] ? `<rect class="bar" x="${x}" y="${base - h}" width="${bw}" height="${h}" rx="3"/><text class="cnt" x="${cx}" y="${base - h - 4}">${n[m]}</text>` : ''}<text x="${cx}" y="${H - 3}">${lab}</text>`;
  }).join('');
  const total = Object.values(n).reduce((a, b) => a + b, 0);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Sessions par mois sur 12 mois : ${total} au total"><line x1="0" y1="${base}" x2="${W}" y2="${base}"/>${bars}</svg>`;
}
function styleSummary(rows) { // « En tête : 3 · En moulinette : 2 · Non précisé : 1 »
  const n = k => rows.filter(x => (x.style || null) === k).length, parts = [['En tête', n('tete')], ['En moulinette', n('moulinette')], ['Non précisé', n(null)]].filter(x => x[1]);
  return rows.length && (n('tete') || n('moulinette')) ? `<div class="mut" style="margin-top:2px">${parts.map(x => `${x[0]} : ${x[1]}`).join(' · ')}</div>` : '';
}
function sessionCard(s) {
  const done = s.asc.filter(x => DONE.includes(x.status)).length;
  return `<div class="box"><div class="row" style="align-items:center"><b style="flex:1">${dateFr(s.started)}</b><button class="chip" data-act="delsess" data-v="${s.id}">Supprimer</button></div><div class="mut">${done} réussite${done > 1 ? 's' : ''} · ${s.asc.length} voie${s.asc.length > 1 ? 's' : ''} notée${s.asc.length > 1 ? 's' : ''}</div>${styleSummary(s.asc)}${catHtml(s.asc)}</div>`;
}
function sessionView() {
  const p = S.profile, a = p.session, list = p.sessions;
  const groups = {}; list.forEach(s => (groups[monthKey(s.started)] ||= []).push(s));
  const keys = Object.keys(groups).sort().reverse();
  const open = k => S.monthOpen[k] ?? (k === keys[0]); // le mois le plus récent est ouvert par défaut
  return `<div class="box"><h2 style="font-size:22px;margin-bottom:8px">${a ? 'Session en cours' : 'Nouvelle session'}</h2>${a ? `<div style="margin-bottom:12px">${styleSummary(a.asc)}${catHtml(a.asc) || '<span class="mut">Ouvrez une voie dans le topo et choisissez son statut pour cette session.</span>'}</div><button class="btn" data-act="endsess">Terminer la session</button>` : `<p class="mut" style="margin-top:0">Démarrer une nouvelle session.</p><button class="btn" data-act="startsess">Démarrer</button>`}</div>
  <div class="box"><h3 style="margin-bottom:8px">Sessions par mois</h3>${sessionsChart(list)}</div>
  <h3 style="margin:18px 0 6px">Sessions passées</h3>${keys.map(k => `<section class="month"><button class="mh" data-act="mon" data-v="${k}" aria-expanded="${open(k)}"><span class="chev">${open(k) ? '▾' : '▸'}</span><b style="flex:1;text-transform:capitalize">${monthLabel(k)}</b><span class="mut">${groups[k].length} session${groups[k].length > 1 ? 's' : ''}</span></button>${open(k) ? groups[k].map(sessionCard).join('') : ''}</section>`).join('') || '<p class="mut">Aucune session terminée pour le moment.</p>'}`;
}

const standalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
function pseudoBox() {
  return `<div class="box"><h3 style="margin-bottom:8px">Mon pseudo</h3><div class="row"><input type="text" id="newpseudo" maxlength="20" value="${e(S.user.pseudo)}" autocomplete="username" aria-label="Pseudo"><button class="btn" data-act="savepseudo">Enregistrer</button></div><p class="mut" style="margin-bottom:0">3 à 20 caractères.</p></div>`;
}
function offlineBox() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<div class="box"><h3 style="margin-bottom:8px">Mode hors ligne</h3><p class="mut" style="margin-top:0">${S.offline ? '📴 Pas de réseau en ce moment.' : '🟢 Connecté.'} ${S.pending ? S.pending + ' action(s) en attente d’envoi.' : 'Aucune action en attente.'} Vos réussites sont enregistrées sur le téléphone puis envoyées automatiquement.</p><div class="sts"><button class="chip" data-act="dlwall">📥 Télécharger le mur pour le hors-ligne</button>${installEvt ? `<button class="chip" data-act="install">📲 Installer l’application</button>` : ''}</div>${!standalone() && ios ? '<p class="mut" style="margin-bottom:0">Sur iPhone : touchez Partager puis « Sur l’écran d’accueil » pour installer l’application.</p>' : ''}</div>`;
}

function profilView() {
  const { stats: s } = S.profile;
  const tot = Object.values(s.counts).reduce((a, b) => a + b, 0) || 1;
  const ch = S.profile.champ;
  return `<div class="stat"><div><b>${ch.points}</b>points ce mois-ci</div><div><b>🥇${ch.medals.gold} 🥈${ch.medals.silver} 🥉${ch.medals.bronze}</b>palmarès</div></div>
  <div class="stat"><div><b>${s.asc}</b>ascensions en session</div><div><b>${s.done}</b>voies réussies</div><div><b>${s.best || '—'}</b>plus haute cotation</div></div>
  ${skillsBox()}
  <div class="box"><h3 style="margin-bottom:10px">Mes statuts</h3>${ST.map(x => `<div class="mut" style="display:flex;justify-content:space-between"><span>${x[1]}</span><b style="color:var(--ink)">${s.counts[x[0]]}</b></div><div class="meter"><i style="width:${s.counts[x[0]] / tot * 100}%"></i></div>`).join('')}</div>
  <div class="box"><h3 style="margin-bottom:10px">Voies les plus répétées</h3>${s.top.map(t => `<div class="v" style="border:0;padding:6px 0;cursor:default"><span class="dot" style="background:${COL[t.color]}"></span><b>${t.grade}</b><span class="n">Relais ${t.rel}</span><b>${t.n}×</b></div>`).join('') || '<p class="mut" style="margin:0">Pas encore d’ascension enregistrée en session.</p>'}</div>
  ${pseudoBox()}
  ${offlineBox()}
  <div class="box"><h3 style="margin-bottom:8px">Mon rôle</h3>${S.user.role === 'admin' ? '<p class="mut" style="margin:0">Vous êtes administrateur (les rôles se gèrent dans l’onglet Club).</p>' : `<div class="sts"><button class="chip ${S.user.role === 'user' ? 'on' : ''}" data-act="myrole" data-v="user">Grimpeur</button><button class="chip ${S.user.role === 'opener' ? 'on' : ''}" data-act="myrole" data-v="opener">Ouvreur</button></div><p class="mut" style="margin-bottom:0">Les ouvreurs peuvent modifier le topo (relais et voies).</p>`}</div>
  <div class="box"><h3 style="margin-bottom:8px">Supprimer mon compte</h3><p class="mut" style="margin-top:0">Supprime définitivement votre compte, vos statuts, sessions et commentaires.</p><input type="password" id="delpw" placeholder="Mot de passe pour confirmer" autocomplete="current-password"><button class="btn del" style="margin-top:8px" data-act="delaccount">Supprimer mon compte</button></div>`;
}

function statsView() {
  const c = S.club, us = c.users;
  const byCot = [...us].sort((a, b) => ci(b.best) - ci(a.best) || b.asc - a.asc);
  const byAsc = [...us].sort((a, b) => b.asc - a.asc);
  const byAch = [...us].sort((a, b) => b.ach - a.ach);
  const li = (arr, f) => arr.slice(0, 8).map((u, i) => `<div class="v" style="border:0;padding:7px 0;cursor:default${u.id === S.user.id ? ';font-weight:700' : ''}"><b style="min-width:26px;color:var(--mut)">${i + 1}</b><span class="n" style="color:var(--ink)">${e(u.pseudo)}</span><b>${f(u)}</b></div>`).join('');
  return `<div class="stat"><div><b>${us.length}</b>grimpeurs inscrits</div><div><b>${c.voies}</b>voies ouvertes</div><div><b>${c.avg}%</b>réussite moyenne</div></div>
  <div class="grid"><div class="box"><h3 style="margin-bottom:8px">Plus hautes cotations</h3>${li(byCot, u => u.best || '—')}</div><div class="box"><h3 style="margin-bottom:8px">Plus assidus</h3>${li(byAsc, u => u.asc + ' asc.')}</div><div class="box"><h3 style="margin-bottom:8px">Chasseurs de succès</h3>${li(byAch, u => u.ach + ' 🏆')}</div><div class="box"><h3 style="margin-bottom:8px">Voies les plus dures</h3>${c.hard.map(v => `<div class="v" style="border:0;padding:7px 0;cursor:default"><span class="dot" style="background:${COL[v.color]}"></span><b>${v.grade}</b><span class="n">Relais ${v.rel}</span><span class="mut">${v.pct}%</span></div>`).join('') || '<p class="mut" style="margin:0">Aucune voie.</p>'}</div></div>
  ${S.members ? `<div class="box"><h3 style="margin-bottom:8px">📢 Message à tous les inscrits</h3><p class="mut" style="margin-top:0">Il apparaît dans les notifications de chaque membre (${S.members.length - 1} destinataire${S.members.length > 2 ? 's' : ''}).</p><textarea id="annText" rows="3" maxlength="500" placeholder="Votre message (500 caractères maximum)" aria-label="Message"></textarea><button class="btn" style="margin-top:8px" data-act="announce">Envoyer à tous</button></div>` : ''}
  ${S.members ? `<div class="box"><h3 style="margin-bottom:8px">Membres (administration)</h3>${S.members.map(m => `<div class="row" style="align-items:center;margin-bottom:6px"><span style="flex:1">${e(m.pseudo)}</span><select data-role="${m.id}" style="width:auto">${ROLES.map(r => `<option value="${r[0]}" ${m.role === r[0] ? 'selected' : ''}>${r[1]}</option>`).join('')}</select></div>`).join('')}</div>` : ''}`;
}

function achPopup() {
  const l = S.newAch;
  return `<div class="ov" style="z-index:13;align-items:center"><div class="sheet pop" role="dialog" aria-label="Succès débloqués"><h2>🏆 ${l.length > 1 ? 'Succès débloqués !' : 'Succès débloqué !'}</h2>${l.slice(0, 6).map(x => `<div class="ach done" style="margin-top:10px"><span class="ai">${x.icon}</span><div><b>${e(x.title)}</b><div class="mut">${e(x.desc)}</div></div></div>`).join('')}${l.length > 6 ? `<p class="mut">…et ${l.length - 6} autre(s), à retrouver dans l’onglet Succès.</p>` : ''}<button class="btn" style="width:100%;margin-top:16px" data-act="ackach">Super !</button></div></div>`;
}

function achView() {
  const a = S.ach, cats = [...new Set(a.list.map(x => x.cat))];
  return `<div class="stat"><div><b>${a.unlocked}/${a.total}</b>succès débloqués</div></div>` + cats.map(cat => {
    const items = a.list.filter(x => x.cat === cat);
    return `<h3 style="margin:18px 0 10px">${cat} <span class="mut">${items.filter(x => x.done).length}/${items.length}</span></h3><div class="grid">${items.map(x => `<div class="ach ${x.done ? 'done' : ''}"><span class="ai">${x.icon}</span><div style="flex:1;min-width:0"><b>${e(x.title)}</b><div class="mut">${e(x.desc)}</div>${x.done ? `<div class="mut">Débloqué le ${new Date(x.at).toLocaleDateString('fr-FR')}</div>` : x.goal > 1 ? `<div class="meter"><i style="width:${x.cur / x.goal * 100}%"></i></div><div class="mut">${x.cur} / ${x.goal}</div>` : ''}</div></div>`).join('')}</div>`;
  }).join('');
}

const MEDAL = ['🥇', '🥈', '🥉'];
const periodLabel = p => new Date(p + '-01T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const medalIcon = m => ({ gold: '🥇', silver: '🥈', bronze: '🥉' }[m] || '');

function champPopup() {
  return `<div class="ov" style="z-index:14;align-items:center"><div class="sheet pop" role="dialog" aria-label="Championnat clôturé"><h2>🏁 Championnat clôturé</h2>${S.newChamp.map(r => `<p style="margin:12px 0 0"><b>${periodLabel(r.period)}</b><br>${r.medal ? medalIcon(r.medal) + ' ' : ''}${r.rank === 1 ? '1er' : r.rank + 'e'} avec <b>${r.points} pts</b>${r.medal ? ' — la médaille rejoint votre palmarès !' : ''}</p>`).join('')}<p class="mut">Le compteur de points repart à zéro : un nouveau championnat commence.</p><button class="btn" style="width:100%;margin-top:12px" data-act="ackchamp">C’est reparti !</button></div></div>`;
}

function clubView() {
  const t = S.clubTab;
  return `<div class="bar">${[['champ', '🏅 Championnat'], ['hall', '🏛️ Hall of fame'], ['stats', '📊 Stats du club']].map(x => `<button class="chip ${t === x[0] ? 'on' : ''}" data-act="clubtab" data-v="${x[0]}">${x[1]}</button>`).join('')}</div>` + (t === 'champ' ? champView() : t === 'hall' ? hallView() : statsView());
}

function champView() {
  const c = S.champ, me = c.me;
  const rows = c.ranking.map(r => `<div class="v" style="border:0;padding:7px 0;cursor:default${r.id === S.user.id ? ';font-weight:700' : ''}"><b style="min-width:34px">${MEDAL[r.rank - 1] || r.rank}</b><span class="n" style="color:var(--ink)">${e(r.pseudo)}</span><b>${r.points} pts</b></div>`).join('');
  const small = (arr, f) => arr.map(x => `<div class="row" style="padding:4px 0"><span style="flex:1">${e(x.pseudo)}</span><b>${f(x)}</b></div>`).join('') || '<p class="mut" style="margin:0">Rien pour l’instant.</p>';
  return `<div class="stat"><div><b>${me.points}</b>mes points · ${periodLabel(c.period)}</div><div><b>${me.rank ? '#' + me.rank : '—'}</b>mon rang</div><div><b>${c.daysLeft}</b>jour(s) avant la clôture</div></div>
  <div class="grid"><div class="box"><h3 style="margin-bottom:8px">Classement du mois</h3>${rows || '<p class="mut" style="margin:0">Personne n’a encore marqué de points ce mois-ci. À vous de jouer !</p>'}</div>
  <div class="box"><h3 style="margin-bottom:8px">Mes derniers points</h3>${me.entries.map(x => `<div class="row" style="padding:4px 0"><span style="flex:1" class="mut">${e(x.label)}</span><b>+${x.points}</b></div>`).join('') || '<p class="mut" style="margin:0">Réussissez une voie pour marquer vos premiers points.</p>'}</div>
  <div class="box"><h3 style="margin-bottom:8px">Explorateurs du mois</h3>${small(c.explorers, x => x.n + ' voies')}<h3 style="margin:14px 0 8px">Premières ascensions</h3>${small(c.firsts, x => x.n)}</div></div>
  <details class="box"><summary>Comment sont calculés les points ?</summary><p class="mut">Chaque voie vaut des <b>points de base</b> selon sa cotation (4 : 10 · 5 : 20 · 6a-6b+ : 35 · 6c-7a+ : 50 · 7b-7c+ : 70 · 8a et + : 100), multipliés par un <b>coefficient de popularité</b> : plus la voie a été réussie par de membres différents, moins elle rapporte (de ×2 pour une voie peu réussie à ×0,25 au-delà de 100 réussites). Une voie vaut toujours au moins 5 points. <b>Les points ne sont attribués que pendant une session ouverte</b> : cocher une voie hors session n’en rapporte pas. <b>Une voie rapporte des points à chaque nouvelle session où vous la réussissez</b>, mais une seule fois par jour ; la répéter dans la même session ne rapporte rien. Les bonus de séance (5 et 10 nouvelles voies) ne comptent que les voies pas encore réussies ce mois-ci.</p><p class="mut"><b>Bonus :</b> +20 % si réussie du premier coup (à vue ou flash) · +30 pts première ascension de la voie · +30 pts à l’ouvreur quand quelqu’un réussit sa voie pour la première fois · +50 pts pour une cotation supérieure à votre meilleure · +30 pts pour 5 nouvelles voies dans une séance, +75 pts pour 10.</p><p class="mut">Les points sont figés au moment de la réussite. À la fin du mois, le podium reçoit une médaille et les compteurs repartent à zéro.</p></details>
  ${c.past.length ? `<h3 style="margin:18px 0 10px">Championnats passés</h3><div class="grid">${c.past.map(p => `<div class="box"><b>${periodLabel(p.period)}</b>${p.podium.map(r => `<div class="row" style="padding:4px 0"><span style="flex:1">${medalIcon(r.medal)} ${e(r.pseudo)}</span><b>${r.points} pts</b></div>`).join('')}</div>`).join('')}</div>` : ''}`;
}

function hallView() {
  return `<p class="mut" style="margin-top:0">Les records du club depuis la création du site.</p><div class="grid">${S.hall.records.map(r => `<div class="box"><h3 style="margin-bottom:8px">${r.icon} ${e(r.title)}</h3>${r.top.map((t, i) => `<div class="row" style="padding:4px 0"><b style="min-width:26px">${MEDAL[i]}</b><span style="flex:1">${e(t.pseudo)}</span><b>${t.value}</b>${t.extra ? `<span class="mut">${periodLabel(t.extra)}</span>` : ''}</div>`).join('') || '<p class="mut" style="margin:0">Pas encore de record.</p>'}</div>`).join('')}</div>`;
}

function loginView() {
  return `<button class="chip" style="position:fixed;top:12px;right:12px" data-act="theme">${themeLabel()}</button><div class="login"><h1>Topo</h1><p class="mut">Toutes les voies du club, vos ascensions, vos sessions.</p><div class="box"><div class="bar"><button class="chip ${S.auth === 'in' ? 'on' : ''}" data-act="auth" data-v="in">Se connecter</button><button class="chip ${S.auth === 'up' ? 'on' : ''}" data-act="auth" data-v="up">Créer un compte</button></div><input type="text" id="pseudo" placeholder="Pseudo" autocomplete="username" maxlength="20"><input type="password" id="pw" placeholder="Mot de passe" autocomplete="${S.auth === 'in' ? 'current-password' : 'new-password'}">${S.err ? `<p class="err">${e(S.err)}</p>` : ''}<button class="btn" style="width:100%;margin-top:8px" data-act="login">${S.auth === 'in' ? 'Se connecter' : 'Créer mon compte'}</button></div></div>`;
}

const themeNow = () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
const themeLabel = () => themeNow() === 'dark' ? '☀️ Mode jour' : '🌙 Mode nuit';

function netBar() {
  if (!S.offline && !S.pending) return '';
  const n = S.pending ? ` · ${S.pending} action${S.pending > 1 ? 's' : ''} en attente` : '';
  return `<div class="net ${S.offline ? 'off' : ''}" role="status"><span>${S.offline ? '📴 Hors ligne' + (S.pending ? '' : ' — vos actions seront envoyées au retour du réseau') : '🔄 Synchronisation en cours'}${n}</span><span style="flex:1"></span><button class="chip" data-act="retry">Réessayer</button></div>`;
}

// ---- Notifications du club : cloche dans l'en-tête + boîte de lecture ----
const unreadN = () => (S.topo && S.topo.unread) || 0;
const unreadLabel = () => unreadN() ? `Notifications (${unreadN()} non lue${unreadN() > 1 ? 's' : ''})` : 'Notifications';
const unreadBadge = () => unreadN() ? `<span class="badge">${unreadN() > 9 ? '9+' : unreadN()}</span>` : '';
function setBadge(n) { // met à jour la pastille sans refaire toute la page (on ne perd pas un commentaire en cours de saisie)
  if (S.topo) S.topo.unread = n;
  const b = document.querySelector('.bell'); if (!b) return;
  const old = b.querySelector('.badge'); if (old) old.remove();
  if (n > 0) { const sp = document.createElement('span'); sp.className = 'badge'; sp.textContent = n > 9 ? '9+' : String(n); b.appendChild(sp); }
  b.setAttribute('aria-label', unreadLabel());
}
const NOTIF_ICON = { message: '📢', voies_cleared: '🧹', voie_added: '➕', voie_deleted: '🗑️', comment: '💬', video: '🎬', contest: '⚖️', grade_changed: '🔁', trophy: '🏆', achievement: '🏅' };
const MEDAL_TXT = { gold: ['🥇', 'd’or'], silver: ['🥈', 'd’argent'], bronze: ['🥉', 'de bronze'] };
function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 172800) return 'hier';
  if (s < 30 * 86400) return `il y a ${Math.floor(s / 86400)} j`;
  return new Date(iso).toLocaleDateString('fr-FR');
}
function notifText(n) {
  const who = `<b>${e(n.actor || 'Un membre')}</b>`, d = n.data, cur = n.voie ? { ...d, ...n.voie } : d; // voie encore au topo : cotation, couleur et relais à jour
  const dot = c => `<span class="dot" style="width:11px;height:11px;vertical-align:-1px;background:${COL[c] || '#999'}"></span>`;
  const vd = x => `<b>${x.grade === 'NC' ? 'non cotée' : e(x.grade)}</b> ${dot(x.color)} <span class="mut">relais ${x.rel ?? '?'}</span>`;
  const list = a => [...new Set(a)].join(', ');
  switch (n.type) {
    case 'voie_added': case 'voie_deleted': {
      const add = n.type === 'voie_added', items = d.items || [d], cnt = d.n || items.length;
      if (cnt === 1) return `${who} a ${add ? 'ajouté une voie' : 'supprimé la voie'} ${vd(n.voie ? cur : items[0])}`;
      return `${who} a ${add ? 'ajouté' : 'supprimé'} <b>${cnt} voies</b> <span class="mut">(relais ${list(items.map(x => x.rel))}${cnt > items.length ? '…' : ''})</span>`;
    }
    case 'comment': return `${who} a commenté la voie ${vd(cur)} : « ${e(d.text)} »`;
    case 'video': return `${who} a ajouté une vidéo sur la voie ${vd(cur)}`;
    case 'contest': return `${who} conteste la cotation de la voie ${vd(cur)} et propose <b>${e(d.proposed)}</b>`;
    case 'grade_changed': if (d.from === 'NC') return `${who} a fixé la cotation de la voie ${dot(cur.color)} <span class="mut">relais ${cur.rel ?? '?'}</span> : <b>${e(d.to)}</b>`; return `${who} a changé la cotation de la voie ${dot(cur.color)} <span class="mut">relais ${cur.rel ?? '?'}</span> : <b>${e(d.from)}</b> → <b>${e(d.to)}</b>`;
    case 'trophy': { const m = MEDAL_TXT[d.medal] || ['🏆', '']; return `${who} a remporté la médaille ${m[1]} ${m[0]} du championnat de ${e(periodLabel(d.period))} <span class="mut">(${d.points} pts)</span>`; }
    case 'message': return `${who} : <span class="msg">${e(d.text)}</span>`;
    case 'voies_cleared': return `${who} a effacé <b>toutes les voies</b> du mur (${d.n}) : de nouvelles voies arrivent.`;
    case 'achievement': {
      const items = d.items || [d], cnt = d.n || items.length, you = n.mine ? 'Bravo ! Vous avez' : `${who} a`; // notification privée : c'est mon propre succès
      return cnt === 1 ? `${you} débloqué le succès ${items[0].icon} « ${e(items[0].title)} »` : `${you} débloqué <b>${cnt} succès</b> <span class="mut">${items.slice(-4).map(x => e(x.title)).join(', ')}${cnt > 4 ? '…' : ''}</span>`;
    }
  }
  return who;
}
function notifPanel() {
  const items = S.notifItems;
  const row = n => {
    const inner = `<span class="nico" aria-hidden="true">${NOTIF_ICON[n.type] || '🔔'}</span><span class="nbody">${notifText(n)}<span class="ntime">${ago(n.created_at)}</span></span>`;
    const cls = `nitem${S.notifNew.has(n.id) ? ' new' : ''}`;
    return n.voie || n.type === 'trophy' || n.type === 'achievement' ? `<button class="${cls}" data-act="gotonotif" data-v="${n.id}">${inner}</button>` : `<div class="${cls}">${inner}</div>`;
  };
  return `<div class="ov nov" data-act="closenotif"><div class="notif" role="dialog" aria-label="Notifications"><div class="nhead"><h3>Notifications</h3><button class="chip" data-act="closenotif">Fermer</button></div>${S.offline ? '<p class="mut" style="margin:0;padding:8px 14px">📴 Hors ligne : dernière liste enregistrée sur le téléphone.</p>' : ''}${items === null ? '<p class="mut" style="padding:14px">Chargement…</p>' : items.length ? items.map(row).join('') : '<p class="mut" style="padding:14px">Rien de nouveau pour l’instant.</p>'}</div></div>`;
}
async function openNotifs() {
  S.notifOpen = true; S.notifNew = new Set();
  S.notifItems = (clone(await TopoDB.get('kv', 'notifs')) || {}).items || null; render(); // d'abord la copie du téléphone
  try {
    const d = await cachedGet('notifs', '/api/notifications');
    S.notifItems = d.items;
    if (!S.offline) { // les nouvelles restent surlignées le temps de la lecture, puis la pastille repasse à zéro
      S.notifNew = new Set(d.items.filter(i => i.unread).map(i => i.id));
      if (d.unread) { await api('POST', '/api/notifications/read'); setBadge(0); }
    }
  } catch (er) { if (!(er instanceof Offline)) console.warn(er); }
  render();
}
async function pollNotifs() { // toutes les minutes, en ligne : met à jour la pastille
  if (!S.user || S.offline || S.notifOpen || document.visibilityState !== 'visible') return;
  try { const d = await api('GET', '/api/notifications/count'); if (d.unread !== unreadN()) setBadge(d.unread); } catch { }
}
async function goToVoie(vid, openSheet) { // affiche la voie dans le topo, avec son relais (et ouvre sa fiche si demandé)
  const n = relNum(vid);
  if (n === null) return alert('Cette voie n’existe plus dans le topo.');
  S.tab = 'topo'; S.open = openSheet ? vid : null; S.draft = null; S.fl = []; S.focus = vid;
  if (S.sector !== 'all') S.sector = n > 30 ? 'all' : sectorOf(n);
  if (openSheet) { S.comments = []; S.videos = []; }
  await hydrate(); render();
  const row = document.querySelector(`.v[data-act="open"][data-v="${vid}"]`); if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  setTimeout(() => { if (S.focus === vid) S.focus = null; const r = document.querySelector(`.v[data-v="${vid}"]`); if (r) r.classList.remove('hl'); }, 3500);
  load().catch(er => console.warn(er));
}

// ---- Tags d'une voie ----
function tagsForm(d) { // formulaire ouvreur : on coche autant de tags qu'on veut dans chaque catégorie
  return S.topo.tagDefs.map(c => `<fieldset class="tagset"><legend>${e(c.label)}</legend><div class="sts">${c.tags.map(t => { const on = (d.tags || []).includes(t.k); return `<button type="button" class="chip ${on ? 'on' : ''}" data-act="tag" data-v="${t.k}" aria-pressed="${on}">${e(t.l)}</button>`; }).join('')}</div></fieldset>`).join('');
}
function tagsBlock(v) { // fiche de la voie : tags rangés par catégorie
  const tags = v.tags || [];
  if (!tags.length || !S.topo.tagDefs) return '';
  return `<div class="sb"><h3>Caractéristiques</h3>${S.topo.tagDefs.map(c => { const mine = c.tags.filter(t => tags.includes(t.k)); return mine.length ? `<div style="margin-bottom:8px"><div class="mut">${e(c.label)}</div><div class="sts" style="margin-top:4px">${mine.map(t => `<span class="tag">${e(t.l)}</span>`).join('')}</div></div>` : ''; }).join('')}</div>`;
}

// ---- Forces et faiblesses (profil) ----
function skillsBox() {
  if (!S.topo || !S.topo.tagDefs || typeof Coach === 'undefined') return '';
  const sk = Coach.skills(S.topo, S.profile);
  const tone = s => s >= 65 ? 'strong' : s >= 45 ? 'mid' : 'weak', word = s => s >= 65 ? 'À l’aise' : s >= 45 ? 'Correct' : 'À travailler';
  if (!sk.enough) return `<div class="box"><h3 style="margin-bottom:8px">Forces et faiblesses</h3><p class="mut" style="margin:0">Pas encore assez de données : il faut avoir noté au moins 5 voies qui ont des caractéristiques (dalle, dévers, réglette…). Cochez vos voies pendant vos sessions et revenez ici.</p></div>`;
  const duel = d => {
    const a = d.a.score, b = d.b.score, ok = a !== null && b !== null, pa = ok ? Math.round(a / Math.max(1, a + b) * 100) : 50, pas = n => `${n} passage${n > 1 ? 's' : ''}`;
    return `<div class="duel"><h4>${e(d.title)}</h4><div class="dl"><span class="${d.winner === 'a' ? 'win' : ''}"><b>${e(d.a.label)}</b> ${a === null ? '—' : a + ' %'}</span><span class="${d.winner === 'b' ? 'win' : ''}">${b === null ? '—' : b + ' %'} <b>${e(d.b.label)}</b></span></div><div class="dbar" role="img" aria-label="${e(d.verdict)}">${ok ? `<i class="a" style="width:${pa}%"></i><i class="b" style="width:${100 - pa}%"></i>` : '<i class="na" style="width:100%"></i>'}</div><p class="mut" style="margin:6px 0 0">${e(d.verdict)} <span>(${pas(d.a.passages)} d’un côté, ${pas(d.b.passages)} de l’autre)</span></p></div>`;
  };
  const cats = [...new Set(sk.tags.map(t => t.cat))].map(c => sk.tags.filter(t => t.cat === c));
  const names = l => l.map(t => `<b>${e(t.label)}</b> (${t.score} %)`).join(', ');
  return `<div class="box"><h3 style="margin-bottom:10px">Forces et faiblesses</h3>${sk.duels.map(duel).join('')}
    <div class="sksum">${sk.strengths.length ? `<p>💪 <b>Points forts</b> : ${names(sk.strengths)}</p>` : ''}${sk.weaknesses.length ? `<p>🎯 <b>À travailler</b> : ${names(sk.weaknesses)}</p>` : '<p>🎯 Aucune faiblesse marquée pour l’instant.</p>'}${sk.unexplored.length ? `<p>🧭 <b>À explorer</b> : ${sk.unexplored.map(t => e(t.label)).join(', ')} <span class="mut">(moins de 3 voies tentées)</span></p>` : ''}</div>
    ${cats.map(list => `<div class="skcat"><div class="mut">${e(list[0].catLabel)}</div>${list.map(t => `<div class="sk"><span class="skl">${e(t.label)}</span><span class="skb">${t.score === null ? '' : `<i class="${tone(t.score)}" style="width:${t.score}%"></i>`}</span><span class="skv">${t.score === null ? `<span class="mut">${t.n} voie${t.n > 1 ? 's' : ''} tentée${t.n > 1 ? 's' : ''} sur ${t.wall}</span>` : `<b>${t.score} %</b> <span class="mut">${word(t.score)} · ${t.n} voies${t.ratio >= 1.3 ? ' · ❤ souvent choisi' : t.ratio !== null && t.ratio <= 0.7 ? ' · 💤 rarement choisi' : ''}</span>`}</span></div>`).join('')}</div>`).join('')}
    <p class="mut" style="margin:12px 0 0">Aisance = vos résultats sur les voies tentées (à vue > flash > après travail > travail en cours), avec plus de poids pour les voies plus dures que votre niveau moyen. Une caractéristique est jugée à partir de 3 voies tentées.</p></div>`;
}

// ---- Séance suggérée (facultative) ----
const trainingPlan = () => Coach.training(S.topo, { seed: Coach.hash(`${S.user.id}-${new Date().toISOString().slice(0, 10)}`), skills: Coach.skills(S.topo, S.profile) });
function trainRow(x) {
  const v = x.v;
  return `<button class="v" data-act="gototrain" data-v="${v.id}"><span class="dot" style="background:${COL[v.color]}"></span><b>${v.grade}</b><span class="n" style="white-space:normal">${e(v.name || v.color)} <span class="mut">· relais ${v.rel}</span><br><span class="mut">${e(x.reason)}</span></span></button>`;
}
function trainPanel() {
  const p = trainingPlan();
  const sec = (icon, title, sub, list) => `<div class="sb"><h3>${icon} ${title}</h3><p class="mut" style="margin:0 0 6px">${sub}</p>${list.length ? list.map(trainRow).join('') : '<p class="mut" style="margin:0">Rien à proposer pour le moment.</p>'}</div>`;
  return `<div class="ov" style="z-index:11;align-items:center" data-act="trainclose"><div class="sheet" role="dialog" aria-label="Séance suggérée"><div class="sh" style="background:var(--ink);color:var(--bg)"><div style="flex:1"><h2 style="font-size:24px">Séance suggérée</h2><div>Facultative : ce n’est qu’une idée, grimpez comme vous voulez.</div></div><button class="pill" style="color:inherit;border-color:currentColor" data-act="trainclose">Fermer</button></div>${p.note ? `<div class="sb"><p class="mut" style="margin:0">${e(p.note)}</p></div>` : ''}${sec('🔥', 'Échauffement', '3 voies que vous maîtrisez, de la plus facile à la plus dure.', p.warmup)}${sec('🎯', 'Voies de travail', '1 à 2 voies pour progresser : un projet en cours, ou une nouvelle voie à votre portée.', p.work)}${sec('😌', 'Renforcement des acquis (détente)', 'Facultatif, selon votre énergie : des voies déjà réussies, entre votre échauffement et vos voies de travail.', p.reinforce)}</div></div>`;
}
function trainAsk() {
  return `<div class="ov" style="z-index:11;align-items:center" data-act="trainno"><div class="sheet pop" role="dialog" aria-label="Séance suggérée"><h2>🏁 Session démarrée</h2><p class="mut">Envie d’une séance suggérée ? Échauffement, voies de travail et renforcement : c’est facultatif, vous pouvez aussi grimper librement.</p><button class="btn" style="width:100%" data-act="trainopen">Voir la séance suggérée</button><button class="btn sec" style="width:100%;margin-top:8px" data-act="trainno">Non merci, je grimpe librement</button></div></div>`;
}
function clearModal() {
  const n = allV().length;
  return `<div class="ov" style="z-index:12;align-items:center" data-act="closeclear"><div class="sheet pop" role="dialog" aria-label="Effacer toutes les voies"><h2 style="font-size:20px">🗑️ Effacer toutes les voies ?</h2><p class="mut">${n} voie${n > 1 ? 's seront supprimées' : ' sera supprimée'}, avec leurs statuts, commentaires, votes, tags et vidéos, ainsi que les photos des relais. Les relais et leur numérotation restent. L’historique des réussites, les points, les succès et les médailles sont conservés. Une copie de sécurité de la base est faite juste avant.</p><input type="text" id="clearconf" placeholder="Tapez EFFACER pour confirmer" autocomplete="off" aria-label="Confirmation"><div class="row" style="margin-top:14px"><button class="btn del" data-act="doclear">Tout effacer</button><button class="btn sec" data-act="closeclear">Annuler</button></div></div></div>`;
}

function votePanel(v) { // voie non cotée : chaque inscrit propose une cotation ; un clic sur « 6b : 3 votes » montre qui a voté 6b
  const list = [...v.contests].sort((a, b) => b.n - a.n || ci(a.grade) - ci(b.grade)), total = votesN(v);
  const lead = list.length ? list.filter(c => c.n === list[0].n).map(c => c.grade) : [];
  return `<div class="sb"><h3>Voie non cotée — votez pour sa cotation</h3><p class="mut" style="margin:0 0 8px">${total ? `${total} vote${total > 1 ? 's' : ''} · en tête : <b style="color:var(--ink)">${lead.join(' / ')}</b>` : 'Aucun vote pour le moment : proposez la cotation qui vous semble juste.'}</p>${list.map(c => {
    const open = S.bubble && S.bubble.vid === v.id && S.bubble.grade === c.grade;
    return `<div class="row" style="align-items:center;margin-bottom:6px"><button class="chip ${open ? 'on' : ''}" data-act="voters" data-v="${c.grade}" aria-expanded="${open}">${c.grade} : ${c.n} vote${c.n > 1 ? 's' : ''}</button><span style="flex:1"></span>${canEdit() ? `<button class="chip" data-act="adopt" data-v="${c.grade}" title="Fixer la cotation de la voie">Retenir</button>` : ''}<button class="chip ${c.me ? 'on' : ''}" data-act="vote" data-v="${c.grade}">${c.me ? '✓ Mon vote' : 'Voter ' + c.grade}</button></div>${open ? `<div class="bubble" role="status">Ont voté <b>${e(c.grade)}</b> : ${(c.voters || []).map(e).join(', ') || '—'}</div>` : ''}`;
  }).join('')}<div class="row" style="margin-top:8px"><select id="pcot" aria-label="Ma cotation">${GR.map(g => `<option>${g}</option>`).join('')}</select><button class="btn sec" style="white-space:nowrap" data-act="contest">Voter</button></div><p class="mut" style="margin:8px 0 0">Un seul vote par personne, modifiable. Tant que la voie n’est pas cotée, ses points se calculent avec la cotation la plus votée.</p></div>`;
}

function relModal() {
  const n = S.relEdit.num;
  return `<div class="ov" style="z-index:12;align-items:center" data-act="closerel"><div class="sheet pop" role="dialog" aria-label="Numéro du relais"><h2 style="font-size:20px">Numéro du relais</h2><p class="mut">Le secteur dépend du numéro : relais 1 à 3 = secteur 1, 4 à 6 = secteur 2, etc. Si le numéro est déjà pris, vous pourrez échanger les deux relais.</p><input type="number" id="relnum" min="1" max="999" inputmode="numeric" value="${n}"><div class="row" style="margin-top:14px"><button class="btn" data-act="saverel">Enregistrer</button><button class="btn sec" data-act="closerel">Annuler</button></div></div></div>`;
}

function render() {
  const a = document.getElementById('app');
  const keep = { id: document.activeElement && document.activeElement.id };
  if (!S.user) { a.innerHTML = loginView(); return; }
  const views = { topo, session: sessionView, profil: profilView, club: clubView, succes: achView };
  const ready = S.topo && (S.tab === 'topo' || (S.tab === 'club' ? S.club && S.champ : S.tab === 'succes' ? S.ach : S.profile));
  a.innerHTML = `<header><h1>Topo</h1><button class="pill bell" data-act="notif" aria-haspopup="dialog" aria-label="${unreadLabel()}">🔔${unreadBadge()}</button><button class="pill" data-act="theme" aria-label="Changer de thème">${themeLabel()}</button>${isOpener() ? `<button class="pill ${S.admin ? 'on' : ''}" data-act="admin" aria-pressed="${S.admin}">Mode ouvreur</button>` : ''}<button class="pill" data-act="logout">${e(S.user.pseudo)} · Quitter</button></header>${netBar()}
  <nav>${[['topo', 'Topo'], ['session', 'Sessions'], ['profil', 'Profil'], ['club', 'Club'], ['succes', 'Succès']].map(t => `<button class="${S.tab === t[0] ? 'on' : ''}" data-act="tab" data-v="${t[0]}">${t[1]}</button>`).join('')}</nav>
  <main>${ready ? views[S.tab]() : (S.missing ? '<p class="mut">Ces données ne sont pas encore enregistrées sur ce téléphone : ouvrez cet onglet une fois avec du réseau.</p>' : '<p class="mut">Chargement…</p>')}</main>${S.open !== null && ready ? sheet() : ''}${S.newAch ? achPopup() : ''}${S.newChamp ? champPopup() : ''}${S.relEdit ? relModal() : ''}${S.clearOpen ? clearModal() : ''}${S.trainAsk ? trainAsk() : ''}${S.trainOpen ? trainPanel() : ''}${S.notifOpen ? notifPanel() : ''}${S.zoom ? `<div class="ov" data-act="unzoom" style="z-index:12"><img src="${S.zoom}" alt="" style="max-width:96%;max-height:92%;border-radius:10px"></div>` : ''}`;
  if (keep.id) { const el = document.getElementById(keep.id); if (el) el.focus(); }
}

/* ---------- Actions ---------- */
function syncDraft() {
  if (!S.draft || !document.getElementById('egrade')) return;
  Object.assign(S.draft, { grade: val('egrade'), name: val('ename'), setter: val('esetter') });
}

document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act, v = t.dataset.v, id = S.open;
  if (['close', 'closerel', 'closenotif', 'closeclear', 'trainno', 'trainclose'].includes(a) && t.classList.contains('ov') && ev.target !== t) return; // un clic dans la fiche ne la ferme pas
  try {
    if (a === 'theme') {
      const n = themeNow() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = n;
      try { localStorage.setItem('theme', n); } catch { }
      return render();
    }
    if (a === 'myrole') { S.user = (await api('PUT', '/api/me/role', { role: v })).user; if (v === 'user') S.admin = false; return await load(); }
    if (a === 'delaccount') {
      if (!confirm('Supprimer définitivement votre compte ? Cette action est irréversible.')) return;
      const uid = S.user.id; await api('DELETE', '/api/me', { password: val('delpw') });
      for (const q of await queueItems()) if (q.uid === uid) await TopoDB.del('queue', q.id); // plus de compte : on jette ses actions en attente
      await TopoDB.clear('kv'); try { await caches.delete('topo-media'); } catch { }
      Object.assign(S, { user: null, topo: null, profile: null, club: null, ach: null, newAch: null, champ: null, hall: null, newChamp: null, open: null, draft: null, admin: false, auth: 'in', err: '' }); return render();
    }
    if (a === 'delcomment') { if (!confirm('Supprimer ce commentaire ?')) return; await api('DELETE', `/api/comments/${v}`); return await load(); }
    if (a === 'delsess') { if (!confirm('Supprimer cette session ? Ses ascensions ne compteront plus dans vos statistiques (les statuts de vos voies restent).')) return; await api('DELETE', `/api/sessions/${v}`); return await load(); }
    if (a === 'ackach') { S.newAch = null; render(); await api('POST', '/api/achievements/seen'); return; }
    if (a === 'tries') return await act({ type: 'tries', voieId: id, tries: Math.max(0, (S.topo.tries[id] || 0) + Number(v)) });
    if (a === 'mon') { S.monthOpen[v] = t.getAttribute('aria-expanded') !== 'true'; return render(); }
    if (a === 'voters') { S.bubble = S.bubble && S.bubble.vid === id && S.bubble.grade === v ? null : { vid: id, grade: v }; return render(); }
    if (a === 'adopt') { // ouvreur : retenir une cotation votée (efface les votes)
      const c = findV(id);
      if (!confirm(`Fixer la cotation de cette voie à ${v} ? Les votes seront effacés.`)) return;
      await api('PUT', `/api/voies/${id}`, { color: c.color, grade: v, name: c.name, setter: c.setter }); return await load();
    }
    if (a === 'style') return await act({ type: 'style', voieId: id, style: styOf(id) === v ? null : v });
    if (a === 'savepseudo') {
      const d = await api('PUT', '/api/me/pseudo', { pseudo: val('newpseudo') });
      S.user = d.user; TopoDB.put('kv', 'me', { user: d.user });
      toast('✓ Pseudo modifié'); setTimeout(() => toast(''), 2500);
      return await load();
    }
    if (a === 'retry') { toast('Nouvelle tentative…'); await recover(); toast(''); return; }
    if (a === 'dlwall') return await downloadWall();
    if (a === 'install') { if (installEvt) { installEvt.prompt(); installEvt = null; } return render(); }
    if (a === 'editrel') { S.relEdit = { id: Number(v), num: Number(t.dataset.n) }; render(); const i = document.getElementById('relnum'); if (i) { i.focus(); i.select(); } return; }
    if (a === 'closerel') { S.relEdit = null; return render(); }
    if (a === 'saverel') {
      const id = S.relEdit.id, num = Number(val('relnum'));
      try { await api('PUT', `/api/relais/${id}`, { num }); }
      catch (er) {
        if (er.status !== 409) throw er;
        if (!confirm(`${er.message}. Échanger les numéros des deux relais ?`)) return;
        await api('PUT', `/api/relais/${id}`, { num, swap: true });
      }
      S.relEdit = null;
      if (S.sector !== 'all' && Number.isInteger(num)) S.sector = num > 30 ? 'all' : sectorOf(num); // pour que le relais reste visible
      return await load();
    }
    if (a === 'gotovoie') return await goToVoie(Number(v)); // depuis une session
    if (a === 'notif') { if (S.notifOpen) { S.notifOpen = false; S.notifNew = new Set(); return render(); } return await openNotifs(); }
    if (a === 'closenotif') { S.notifOpen = false; S.notifNew = new Set(); return render(); }
    if (a === 'gotonotif') {
      const n = (S.notifItems || []).find(x => x.id === Number(v)); S.notifOpen = false; S.notifNew = new Set();
      if (!n) return render();
      if (n.type === 'achievement') { S.tab = 'succes'; S.open = null; await hydrate(); render(); load().catch(er => console.warn(er)); return; }
      if (n.type === 'trophy') { S.tab = 'club'; S.clubTab = 'champ'; S.open = null; await hydrate(); render(); load().catch(er => console.warn(er)); return; }
      if (n.voie) return await goToVoie(n.voie.id, true);
      return render();
    }
    if (a === 'trainopen') { S.trainAsk = false; S.trainOpen = true; return render(); }
    if (a === 'trainno') { S.trainAsk = false; return render(); }
    if (a === 'train') { S.trainOpen = true; return render(); }
    if (a === 'trainclose') { S.trainOpen = false; return render(); }
    if (a === 'gototrain') { S.trainOpen = false; return await goToVoie(Number(v), true); }
    if (a === 'announce') {
      const text = val('annText').trim();
      if (!text) return alert('Écrivez un message.');
      if (!confirm(`Envoyer ce message à ${S.members.length - 1} inscrit(s) ?`)) return;
      const r = await api('POST', '/api/announce', { text });
      const el = document.getElementById('annText'); if (el) el.value = '';
      toast(`✓ Message envoyé à ${r.recipients} inscrit(s)`); setTimeout(() => toast(''), 3000); return;
    }
    if (a === 'clearall') { S.clearOpen = true; render(); const i = document.getElementById('clearconf'); if (i) i.focus(); return; }
    if (a === 'closeclear') { S.clearOpen = false; return render(); }
    if (a === 'doclear') {
      if (val('clearconf').trim() !== 'EFFACER') return alert('Tapez EFFACER (en majuscules) pour confirmer.');
      const r = await api('DELETE', '/api/voies', { confirm: 'EFFACER' });
      S.clearOpen = false; S.open = null; S.draft = null;
      toast(`✓ ${r.deleted} voie(s) effacée(s)`); setTimeout(() => toast(''), 3500); return await load();
    }
    if (a === 'sector') { S.sector = v === 'all' ? (S.sector === 'all' ? null : 'all') : (S.sector === Number(v) ? null : Number(v)); return render(); } // re-cliquer sur le secteur choisi le masque de nouveau
    if (a === 'fl') { S.fl = v ? (S.fl.includes(v) ? S.fl.filter(x => x !== v) : [...S.fl, v]) : []; return render(); }
    if (a === 'clubtab') { S.clubTab = v; return render(); }
    if (a === 'ackchamp') { S.newChamp = null; render(); await api('POST', '/api/championship/seen'); return; }
    if (a === 'zoom') { S.zoom = v; return render(); }
    if (a === 'unzoom') { S.zoom = null; return render(); }
    if (a === 'delphoto') { if (!confirm('Supprimer la photo de ce relais ?')) return; await api('DELETE', `/api/relais/${v}/photo`); return await load(); }
    if (a === 'delvideo') { if (!confirm('Supprimer cette vidéo ?')) return; await api('DELETE', `/api/videos/${v}`); return await load(); }
    if (a === 'auth') { S.auth = v; S.err = ''; return render(); }
    if (a === 'login') {
      try {
        const d = await api('POST', S.auth === 'in' ? '/api/login' : '/api/register', { pseudo: val('pseudo'), password: val('pw') });
        await TopoDB.clear('kv'); await TopoDB.put('kv', 'me', { user: d.user }); // copies locales propres au compte connecté
        S.user = d.user; S.err = ''; S.tab = 'topo'; S.admin = isOpener() && adminPref();
        await refreshPending(); const n = S.pending ? await syncNow() : 0; if (!n) await load(); return;
      } catch (er) { S.err = er.message; return render(); }
    }
    if (a === 'logout') {
      if (S.pending && !confirm(`${S.pending} action(s) pas encore synchronisée(s) restent sur ce téléphone et seront envoyées à votre prochaine connexion. Se déconnecter ?`)) return;
      await api('POST', '/api/logout');
      await TopoDB.clear('kv'); try { await caches.delete('topo-media'); } catch { }
      Object.assign(S, { user: null, topo: null, profile: null, club: null, ach: null, newAch: null, champ: null, hall: null, newChamp: null, open: null, draft: null, admin: false, pending: 0, pendV: new Set(), offline: false, missing: false });
      return render();
    }
    if (a === 'tab') { S.tab = v; S.open = null; S.draft = null; await hydrate(); render(); load().catch(er => console.warn(er)); return; } // affichage immédiat depuis le téléphone, puis mise à jour
    if (a === 'admin') { S.admin = !S.admin; S.draft = null; try { localStorage.setItem('ouvreur', S.admin ? '1' : '0'); } catch { } return render(); }
    if (a === 'open') { S.open = +v; S.draft = null; S.comments = []; S.videos = []; render(); return await refreshSheet(); }
    if (a === 'close') { S.open = null; S.draft = null; return render(); }
    if (a === 'edit') { const c = findV(id); S.draft = { id: c.id, rel: c.rel, color: c.color, grade: c.grade, name: c.name, setter: c.setter, tags: [...(c.tags || [])] }; return render(); }
    if (a === 'canceledit') { if (!S.draft.id) S.open = null; S.draft = null; return render(); }
    if (a === 'tag') { syncDraft(); const t = S.draft.tags, i = t.indexOf(v); if (i >= 0) t.splice(i, 1); else t.push(v); return render(); } // coche / décoche un tag (plusieurs par catégorie)
    if (a === 'setc') { syncDraft(); S.draft.color = v; return render(); }
    if (a === 'saveedit') {
      syncDraft(); const d = S.draft;
      const body = { color: d.color, grade: d.grade, name: d.name, setter: d.setter, tags: d.tags };
      if (d.id) await api('PUT', `/api/voies/${d.id}`, body); else { await api('POST', `/api/relais/${d.relId}/voies`, body); S.open = null; }
      S.draft = null; return await load();
    }
    if (a === 'delvoie') { if (!confirm('Supprimer cette voie ? Ses vidéos et la photo de son relais seront aussi supprimées.')) return; await api('DELETE', `/api/voies/${S.draft.id}`); S.open = null; S.draft = null; return await load(); }
    if (a === 'stat') { // garde-fou : un statut grisé (première réalisation) ne part jamais vers le serveur
      if (blockedFor((S.topo.first || {})[id], S.topo.session ? 'session' : 'best').includes(v) && stOf(id) !== v) return;
      return await act({ type: 'status', voieId: id, status: stOf(id) === v ? null : v });
    }
    if (a === 'repeat') return await act({ type: 'repeat', voieId: id });
    if (a === 'valid') return await act({ type: 'validate', voieId: id });
    if (a === 'vote') return await act({ type: 'contest', voieId: id, grade: v });
    if (a === 'contest') return await act({ type: 'contest', voieId: id, grade: val('pcot') });
    if (a === 'comment') { const x = val('cm').trim(); if (!x) return; return await act({ type: 'comment', voieId: id, text: x }); }
    if (a === 'addrel') { const r = await api('POST', '/api/relais'); S.topo.relais.push({ id: r.id, num: r.num, voies: [] }); if (S.sector !== 'all') S.sector = r.num > 30 ? 'all' : sectorOf(r.num); render(); return await load(); }
    if (a === 'delrel') { if (!confirm('Supprimer ce relais, toutes ses voies, leurs vidéos et sa photo ?')) return; await api('DELETE', `/api/relais/${v}`); return await load(); }
    if (a === 'addvoie') {
      const r = S.topo.relais.find(x => x.id == v);
      S.draft = { relId: r.id, rel: r.num, color: 'rouge', grade: '5a', name: '', setter: S.user.pseudo, tags: [] }; S.open = 0; S.comments = []; return render();
    }
    if (a === 'startsess') { await act({ type: 'session_start' }); S.trainAsk = true; return render(); } // propose (sans obliger) une séance suggérée
    if (a === 'endsess') return await act({ type: 'session_end' });
  } catch (er) { alert(er.message); }
});

document.addEventListener('change', async ev => {
  const up = ev.target.closest('[data-up]');
  if (up) {
    const f = up.files[0]; up.value = '';
    if (!f) return;
    const photo = up.dataset.up === 'photo', max = photo ? S.topo.limits.photo : S.topo.limits.video;
    if (f.size > max * 1048576) return alert(`Fichier trop volumineux (max ${max} Mo)`);
    try { await sendFile(photo ? `/api/relais/${up.dataset.id}/photo` : `/api/voies/${up.dataset.id}/videos`, up.dataset.up, f); toast(''); await load(); }
    catch (er) { toast(''); alert(er.message); }
    return;
  }
  const r = ev.target.closest('[data-role]'); if (!r) return;
  try { await api('PUT', `/api/users/${r.dataset.role}/role`, { role: r.value }); } catch (er) { alert(er.message); }
  await load();
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && S.notifOpen) { S.notifOpen = false; S.notifNew = new Set(); render(); return; }
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList && ev.target.classList.contains('wm-sec')) { ev.preventDefault(); ev.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); return; } // secteur de la carte au clavier (les éléments SVG n'ont pas de méthode click())
  if (ev.key !== 'Enter') return;
  const id = ev.target.id;
  if (id === 'pw' || id === 'pseudo') document.querySelector('[data-act="login"]').click();
  if (id === 'cm') document.querySelector('[data-act="comment"]').click();
  if (id === 'relnum') document.querySelector('[data-act="saverel"]').click();
  if (id === 'newpseudo') document.querySelector('[data-act="savepseudo"]').click();
});

// ---- Démarrage : on affiche d'abord la copie du téléphone, puis on se met à jour avec le serveur ----
window.addEventListener('online', () => { if (S.user) recover(); });
window.addEventListener('offline', () => { S.offline = true; render(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.user && (S.pending || S.offline)) recover(); else pollNotifs(); });
setInterval(pollNotifs, 60000); // synchronisation de secours à la réouverture
setInterval(() => { if (S.user && (S.pending || S.offline) && document.visibilityState === 'visible') recover(); }, 30000);
window.addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); installEvt = ev; if (S.user) render(); });
window.addEventListener('appinstalled', () => { installEvt = null; if (S.user) render(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => { });
  navigator.serviceWorker.addEventListener('message', async ev => { // le service worker a envoyé la file en arrière-plan
    if (!ev.data || ev.data.type !== 'synced' || !S.user) return;
    await refreshPending();
    const rej = await TopoDB.get('kv', 'rejected');
    if (rej && rej.length) { await TopoDB.del('kv', 'rejected'); alert(`${rej.length} action(s) refusée(s) par le serveur : ${[...new Set(rej)].join(', ')}.`); }
    await load();
  });
}
loadMap();
(async () => {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch { } // demande au navigateur de ne pas effacer les données du téléphone
  const c = await TopoDB.get('kv', 'me');
  if (c && c.user) { S.user = c.user; S.admin = isOpener() && adminPref(); await hydrate(); render(); }
  try {
    const m = await api('GET', '/api/me'); TopoDB.put('kv', 'me', m);
    S.user = m.user;
    if (S.user) { S.admin = isOpener() && adminPref(); await refreshPending(); const n = S.pending ? await syncNow() : 0; if (!n) await load(); }
  } catch (er) { if (!(er instanceof Offline)) console.warn(er); }
  render();
})();
