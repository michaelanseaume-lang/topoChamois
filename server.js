'use strict';
require('dotenv').config();
const express = require('express');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const SECRET = process.env.SESSION_SECRET;
if (!SECRET || SECRET.length < 16) { console.error('SESSION_SECRET manquant ou trop court dans .env'); process.exit(1); }
const PORT = process.env.PORT || 3000;
let DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'topo.db');
// Si DB_PATH désigne un dossier (ex : /mnt/disque/topo/), la base s'appellera topo.db à l'intérieur
if (DB_PATH.endsWith('/') || (fs.existsSync(DB_PATH) && fs.statSync(DB_PATH).isDirectory())) DB_PATH = path.join(DB_PATH, 'topo.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

let db;
try { db = new Database(DB_PATH); } catch (e) {
  console.error(`Impossible d'ouvrir la base : ${DB_PATH}\n→ ${e.message}\nVérifiez que ce dossier existe et appartient à l'utilisateur qui lance node : ls -ld ${path.dirname(DB_PATH)}`);
  process.exit(1);
}
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, pseudo TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS relais(id INTEGER PRIMARY KEY, num INTEGER NOT NULL UNIQUE,
  photo TEXT, photo_by INTEGER REFERENCES users(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS voies(
  id INTEGER PRIMARY KEY, relais_id INTEGER NOT NULL REFERENCES relais(id) ON DELETE CASCADE,
  color TEXT NOT NULL, grade TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', setter TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS statuses(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE,
  status TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id, voie_id));
CREATE TABLE IF NOT EXISTS validations(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE, PRIMARY KEY(user_id, voie_id));
CREATE TABLE IF NOT EXISTS contests(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE,
  grade TEXT NOT NULL, PRIMARY KEY(user_id, voie_id));
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY, voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL, ended_at TEXT);
-- Une ascension garde un instantané de la voie (cotation, couleur) : l'historique survit au renouvellement du mur.
CREATE TABLE IF NOT EXISTS ascents(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  voie_id INTEGER REFERENCES voies(id) ON DELETE SET NULL,
  grade TEXT NOT NULL, color TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS videos(
  id INTEGER PRIMARY KEY, voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, file TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_voies_relais ON voies(relais_id);
CREATE INDEX IF NOT EXISTS idx_videos_voie ON videos(voie_id);
-- Journal des voies grimpées (durable : survit à la suppression de la voie) et des voies ouvertes, pour les succès
CREATE TABLE IF NOT EXISTS climbs(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER REFERENCES voies(id) ON DELETE SET NULL, grade TEXT NOT NULL, color TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_climbs_user ON climbs(user_id);
CREATE INDEX IF NOT EXISTS idx_climbs_voie ON climbs(voie_id);
CREATE TABLE IF NOT EXISTS openings(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER UNIQUE REFERENCES voies(id) ON DELETE SET NULL, created_at TEXT NOT NULL);
-- Championnat mensuel : journal des points (valeur figée à l'attribution), clôtures, résultats et médailles
CREATE TABLE IF NOT EXISTS points(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, period TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
  points INTEGER NOT NULL, label TEXT NOT NULL, voie_id INTEGER REFERENCES voies(id) ON DELETE SET NULL,
  session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL, created_at TEXT NOT NULL, UNIQUE(user_id, period, kind, ref));
CREATE INDEX IF NOT EXISTS idx_points_period ON points(period, user_id);
CREATE TABLE IF NOT EXISTS championships(period TEXT PRIMARY KEY, closed_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS results(
  period TEXT NOT NULL REFERENCES championships(period), user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL, points INTEGER NOT NULL, medal TEXT, seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(period, user_id));
-- Actions envoyées par les téléphones (file hors ligne) : l'identifiant unique évite de comptabiliser deux fois une même action
CREATE TABLE IF NOT EXISTS sync_actions(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL);
-- Compteur d'essais par voie (cumulé sur toutes les sessions)
CREATE TABLE IF NOT EXISTS voie_tries(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE, n INTEGER NOT NULL, PRIMARY KEY(user_id, voie_id));
-- Notifications du club (fil commun) : un événement = une ligne ; chaque membre a seulement un repère « lu jusqu'à »
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY, type TEXT NOT NULL, actor_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  voie_id INTEGER REFERENCES voies(id) ON DELETE SET NULL, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_notif_actor ON notifications(actor_id, type, created_at);
CREATE TABLE IF NOT EXISTS notif_reads(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, last_id INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
-- Tags d'une voie (prises de main, prises de pieds, physique, style de grimpe)
CREATE TABLE IF NOT EXISTS voie_tags(voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY(voie_id, tag));
-- Première réalisation d'une voie par un membre (son tout premier statut) : elle limite les statuts possibles aux fois suivantes
CREATE TABLE IF NOT EXISTS voie_first(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, voie_id INTEGER NOT NULL REFERENCES voies(id) ON DELETE CASCADE,
  status TEXT NOT NULL, session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL, created_at TEXT NOT NULL, PRIMARY KEY(user_id, voie_id));
CREATE TABLE IF NOT EXISTS user_achievements(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL,
  unlocked_at TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id, key));
CREATE INDEX IF NOT EXISTS idx_ascents_user ON ascents(user_id);
`);

// Migration : bases créées avant l'ajout des photos de relais
if (!db.prepare("SELECT 1 FROM pragma_table_info('relais') WHERE name = 'photo'").get())
  db.exec('ALTER TABLE relais ADD COLUMN photo TEXT; ALTER TABLE relais ADD COLUMN photo_by INTEGER REFERENCES users(id) ON DELETE SET NULL');

if (!db.prepare("SELECT 1 FROM pragma_table_info('statuses') WHERE name = 'tries'").get())
  db.exec('ALTER TABLE statuses ADD COLUMN tries INTEGER NOT NULL DEFAULT 0; ALTER TABLE statuses ADD COLUMN worked_at TEXT');
// Style de grimpe d'une voie : en tête ou en moulinette (champ ajouté au meilleur statut et aux lignes de session)
for (const t of ['statuses', 'ascents'])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'style'`).get()) db.exec(`ALTER TABLE ${t} ADD COLUMN style TEXT`);
// Notifications privées (ex. succès gagné) : un seul destinataire. Les anciennes notifications de succès, visibles par tout le club, sont retirées.
if (!db.prepare("SELECT 1 FROM pragma_table_info('notifications') WHERE name = 'target_id'").get()) db.exec('ALTER TABLE notifications ADD COLUMN target_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
db.prepare("DELETE FROM notifications WHERE type = 'achievement' AND target_id IS NULL").run();
// Reprise de l'existant (une seule fois) : première réalisation = premier statut noté en session, à défaut le meilleur statut enregistré
if (!db.prepare("SELECT 1 FROM meta WHERE key = 'first_init'").get()) {
  db.prepare(`INSERT OR IGNORE INTO voie_first(user_id, voie_id, status, session_id, created_at)
    SELECT a.user_id, a.voie_id, a.status, a.session_id, a.created_at FROM ascents a JOIN sessions s ON s.id = a.session_id
    WHERE a.voie_id IS NOT NULL AND s.ended_at IS NOT NULL ORDER BY s.started_at, a.id`).run();
  db.prepare("INSERT OR IGNORE INTO voie_first(user_id, voie_id, status, session_id, created_at) SELECT user_id, voie_id, status, NULL, updated_at FROM statuses WHERE status != 'non'").run();
  db.prepare("INSERT INTO meta(key, value) VALUES('first_init', ?)").run(new Date().toISOString());
}
// Le statut « non réalisé » n'existe plus (une voie n'est pas réalisée par défaut) ; les essais passent dans leur propre table
db.prepare('INSERT OR IGNORE INTO voie_tries(user_id, voie_id, n) SELECT user_id, voie_id, tries FROM statuses WHERE tries > 0').run();
db.prepare("DELETE FROM statuses WHERE status = 'non'").run();

// ---------- Fichiers envoyés (photos de relais, vidéos de voies) ----------
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(path.dirname(DB_PATH), 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const MAX_PHOTO_MB = Number(process.env.MAX_PHOTO_MB) || 10, MAX_VIDEO_MB = Number(process.env.MAX_VIDEO_MB) || 150;
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const VID_TYPES = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
// Les fichiers ne sont pas supprimés par les « ON DELETE CASCADE » de SQLite : on les efface nous-mêmes.
const rmFiles = files => files.filter(Boolean).forEach(f => fs.unlink(path.join(UPLOAD_DIR, f), () => {}));
function mkUpload(field, types, maxMb, label) {
  const m = multer({
    storage: multer.diskStorage({ destination: UPLOAD_DIR, filename: (_q, f, cb) => cb(null, crypto.randomBytes(16).toString('hex') + '.' + types[f.mimetype]) }),
    fileFilter: (_q, f, cb) => types[f.mimetype] ? cb(null, true) : cb(new Error(`Format non accepté (${label})`)),
    limits: { fileSize: maxMb * 1048576, files: 1 }
  }).single(field);
  return (req, res, next) => m(req, res, err => err
    ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `Fichier trop volumineux (max ${maxMb} Mo)` : err.message })
    : next());
}
const uploadPhoto = mkUpload('photo', IMG_TYPES, MAX_PHOTO_MB, 'JPEG, PNG ou WebP');
const uploadVideo = mkUpload('video', VID_TYPES, MAX_VIDEO_MB, 'MP4, MOV ou WebM');

const GRADES = ['4', '5', '6', '7', '8'].flatMap(n => ['a', 'a+', 'b', 'b+', 'c', 'c+'].map(l => n + l));
const COLORS = ['rouge', 'orange', 'jaune', 'vert', 'bleu', 'violet', 'rose', 'noir', 'blanc', 'gris'];
// « chute » (sortie avec chute) n'existe que pendant une session ; à la fin de la session elle devient « travail en cours »
const STATUSES = ['avue', 'flash', 'apres', 'travail', 'chute'];
const RANK = { avue: 4, flash: 3, apres: 2, travail: 1, chute: 1 }; // à vue > flash > après travail > travail en cours
// La toute première réalisation d'une voie compte : on ne peut pas ensuite la refaire « mieux ».
//  - en session (voie déjà faite) : à vue grisé si le premier résultat était à vue ou flash ; à vue ET flash grisés si le premier résultat comportait une chute / un travail
//  - en correction du meilleur statut (hors session) : on ne peut pas dépasser le premier résultat (flash => pas à vue ; chute / travail => ni à vue ni flash)
const STATUS_LABEL = { avue: 'À vue', flash: 'Flash', apres: 'Après travail', travail: 'Travail en cours', chute: 'Sortie avec chute' };
const blockedFor = (first, ctx) => !first ? [] : ctx === 'session' ? (first === 'avue' || first === 'flash' ? ['avue'] : ['avue', 'flash'])
  : first === 'avue' ? [] : first === 'flash' ? ['avue'] : ['avue', 'flash'];
const firstOf = (uid, vid) => (db.prepare('SELECT status FROM voie_first WHERE user_id = ? AND voie_id = ?').get(uid, vid) || {}).status;
const STYLES = ['tete', 'moulinette'];
// Tags d'une voie : plusieurs choix possibles dans chaque catégorie. La liste est envoyée à l'appli (/api/topo) pour que les libellés restent au même endroit.
const TAG_DEFS = [
  { key: 'main', label: 'Tenue des prises de main', tags: [['reglette', 'Réglette'], ['bac', 'Bac'], ['slopper', 'Slopper'], ['doigts', 'Mono doigt / bi doigt'], ['pince', 'Pince'], ['volume', 'Volume']] },
  { key: 'pieds', label: 'Tenue des prises de pieds', tags: [['petit_pied', 'Petit pied'], ['adherence', 'Adhérence'], ['crochet', 'Crochet talon / pointe']] },
  { key: 'physique', label: 'Physique', tags: [['haut', 'Haut du corps'], ['bas', 'Bas du corps'], ['gainage', 'Gainage'], ['souplesse', 'Souplesse']] },
  { key: 'grimpe', label: 'Style de grimpe', tags: [['placement', 'Placement'], ['devers', 'Dévers'], ['diedre', 'Dièdre'], ['dalle', 'Dalle']] }
];
const TAG_KEYS = TAG_DEFS.flatMap(c => c.tags.map(t => t[0]));
const sr = x => ({ tete: 2, moulinette: 1 }[x] || 0); // à statut égal, l'en-tête est meilleure que la moulinette
const DONE = ['avue', 'flash', 'apres'];
const DONE_SQL = DONE.map(s => `'${s}'`).join(',');
const gi = g => GRADES.indexOf(g);
const now = () => new Date().toISOString();
const isDone = s => DONE.includes(s);
db.prepare('DELETE FROM sync_actions WHERE created_at < ?').run(new Date(Date.now() - 90 * 86400000).toISOString());
class Fail extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } } // refus « propre » d'une action
const need = (cond, msg, status) => { if (!cond) throw new Fail(msg, status); };
const wrap = fn => (req, res) => { try { fn(req, res); } catch (e) { if (e instanceof Fail) return res.status(e.status).json({ error: e.message }); throw e; } };
// Date réelle d'une action faite hors ligne : acceptée si plausible (ni dans le futur, ni plus vieille de 60 jours)
const stamp = at => { const t = Date.parse(at), n = Date.now(); return new Date(t && t <= n + 60000 && t >= n - 60 * 86400000 ? t : n).toISOString(); };
// ---------- Notifications ----------
function voieSnap(v) { const r = db.prepare('SELECT num FROM relais WHERE id = ?').get(v.relais_id); return { grade: v.grade, color: v.color, name: v.name, rel: r ? r.num : null }; }
function notify(type, actorId, voieId, data, targetId) { // targetId : notification privée, visible par cette seule personne
  return db.prepare('INSERT INTO notifications(type, actor_id, voie_id, data, created_at, target_id) VALUES(?,?,?,?,?,?)').run(type, actorId, voieId || null, JSON.stringify(data), now(), targetId || null).lastInsertRowid;
}
// Les actions rapprochées d'un même membre sont regroupées (renouvellement du mur : « 6 voies ajoutées » plutôt que 6 notifications)
function notifyMerged(type, actorId, voieId, item, windowMin = 30, targetId) {
  const old = db.prepare('SELECT id, data FROM notifications WHERE type = ? AND actor_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1').get(type, actorId, new Date(Date.now() - windowMin * 60000).toISOString());
  let data = { items: [item], n: 1 };
  if (old) { const d = JSON.parse(old.data); data = { items: [...d.items, item].slice(-12), n: (d.n || d.items.length) + 1 }; db.prepare('DELETE FROM notifications WHERE id = ?').run(old.id); } // la version regroupée repasse en « non lue »
  return notify(type, actorId, data.n === 1 ? voieId : null, data, targetId);
}
const lastRead = uid => { const r = db.prepare('SELECT last_id FROM notif_reads WHERE user_id = ?').get(uid); return r ? r.last_id : db.prepare('SELECT COALESCE(MAX(id), 0) m FROM notifications').get().m; };
// Visible par un membre : les notifications du club faites par d'autres, et celles qui lui sont adressées en privé (ses propres actions ne le notifient pas)
const VISIBLE = '((n.target_id IS NULL AND (n.actor_id IS NULL OR n.actor_id != @uid)) OR n.target_id = @uid)';
const unreadCount = uid => db.prepare(`SELECT COUNT(*) n FROM notifications n WHERE n.id > @last AND ${VISIBLE}`).get({ last: lastRead(uid), uid }).n;
const ach = require('./achievements')(db, { GRADES, DONE_SQL, notifyMerged });
const champ = require('./championship')(db, { GRADES });
champ.closeMonths();
if (!db.prepare("SELECT 1 FROM meta WHERE key = 'notif_init'").get()) { // première mise en route des notifications : l'existant n'est pas notifié
  db.prepare('SELECT id FROM users').all().forEach(u => ach.evaluate(u.id, true));
  db.prepare("INSERT INTO meta(key, value) VALUES('notif_init', ?)").run(now());
}
db.prepare('INSERT OR IGNORE INTO notif_reads(user_id, last_id) SELECT id, (SELECT COALESCE(MAX(id), 0) FROM notifications) FROM users').run();
const pruneNotifs = () => { db.prepare('DELETE FROM notifications WHERE created_at < ?').run(new Date(Date.now() - 60 * 86400000).toISOString()); db.prepare('DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY id DESC LIMIT 1000)').run(); };
pruneNotifs();
setInterval(() => { try { pruneNotifs(); champ.closeMonths(); } catch (e) { console.error(e); } }, 3600 * 1000).unref(); // clôture automatique au changement de mois

// Ouvreur d'une voie = utilisateur dont le pseudo correspond au champ « ouvreur » (le pseudo est pré-rempli à la création)
function syncOpening(voieId, setter) {
  const u = db.prepare('SELECT id FROM users WHERE pseudo = ?').get(setter);
  if (u) db.prepare(`INSERT INTO openings(user_id, voie_id, created_at) VALUES(?,?,?)
    ON CONFLICT(voie_id) DO UPDATE SET user_id = excluded.user_id`).run(u.id, voieId, now());
}
function addClimb(uid, v, status, at) {
  db.prepare('INSERT INTO climbs(user_id, voie_id, grade, color, status, created_at) VALUES(?,?,?,?,?,?)').run(uid, v.id, v.grade, v.color, status, at || now());
}
const lastClimb = (uid, vid) => db.prepare('SELECT id FROM climbs WHERE user_id = ? AND voie_id = ? ORDER BY id DESC LIMIT 1').get(uid, vid);
function syncClimb(uid, v, prev, st, at) { // une voie réussie = une entrée au journal ; annuler le statut l'annule
  if (isDone(st) && !isDone(prev)) addClimb(uid, v, st, at);
  else if (isDone(st) && prev !== st) { const l = lastClimb(uid, v.id); if (l) db.prepare('UPDATE climbs SET status = ? WHERE id = ?').run(st, l.id); }
  else if (!isDone(st) && isDone(prev)) { const l = lastClimb(uid, v.id); if (l) db.prepare('DELETE FROM climbs WHERE id = ?').run(l.id); }
}
// Reprise de l'existant au premier démarrage avec cette version
db.prepare(`INSERT INTO climbs(user_id, voie_id, grade, color, status, created_at)
  SELECT s.user_id, s.voie_id, v.grade, v.color, s.status, s.updated_at FROM statuses s JOIN voies v ON v.id = s.voie_id
  WHERE s.status IN (${DONE_SQL}) AND NOT EXISTS (SELECT 1 FROM climbs)`).run();
if (!db.prepare('SELECT 1 FROM openings LIMIT 1').get()) db.prepare('SELECT id, setter FROM voies').all().forEach(v => syncOpening(v.id, v.setter));

// ---------- Sauvegarde quotidienne de la base (on garde les N dernières) ----------
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DB_PATH), 'backups');
const BACKUP_KEEP = Math.max(1, Number(process.env.BACKUP_KEEP) || 10);
const BACKUP_RE = /^topo-\d{4}-\d{2}-\d{2}\.db$/;
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TZ || 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
let backingUp = false;
async function dailyBackup() { // une sauvegarde par jour : topo-AAAA-MM-JJ.db ; les plus anciennes au-delà de BACKUP_KEEP sont supprimées
  if (backingUp) return;
  backingUp = true;
  const file = path.join(BACKUP_DIR, `topo-${dayFmt.format(new Date())}.db`);
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    if (!fs.existsSync(file)) {
      await db.backup(file + '.tmp'); // copie cohérente, même pendant que le site tourne
      const copy = new Database(file + '.tmp'); copy.pragma('journal_mode = DELETE'); copy.close(); // fichier autonome (sans -wal / -shm)
      fs.renameSync(file + '.tmp', file);
      console.log('Sauvegarde créée :', file);
    }
    fs.readdirSync(BACKUP_DIR).filter(f => BACKUP_RE.test(f)).sort().reverse().slice(BACKUP_KEEP)
      .forEach(f => { for (const x of [f, f + '-wal', f + '-shm']) try { fs.unlinkSync(path.join(BACKUP_DIR, x)); } catch { } console.log('Ancienne sauvegarde supprimée :', f); });
  } catch (e) {
    console.error('Sauvegarde impossible :', e.message);
    try { fs.unlinkSync(file + '.tmp'); } catch { }
  } finally { backingUp = false; }
}
dailyBackup();
setInterval(dailyBackup, 3600 * 1000).unref(); // vérifie toutes les heures : crée celle du jour si elle manque

// ---------- Auth (cookie signé, sans dépendance) ----------
const COOKIE = 'tok', MAX_AGE = 30 * 24 * 3600;
const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
function makeToken(uid) { const p = `${uid}.${Math.floor(Date.now() / 1000) + MAX_AGE}`; return `${p}.${hmac(p)}`; }
function readToken(req) {
  const m = (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith(COOKIE + '='));
  if (!m) return null;
  const [uid, exp, sig] = decodeURIComponent(m.slice(COOKIE.length + 1)).split('.');
  if (!sig) return null;
  const good = hmac(`${uid}.${exp}`);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return Number(uid);
}
function setCookie(req, res, uid) {
  const flags = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${uid ? MAX_AGE : 0}${req.secure ? '; Secure' : ''}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${uid ? encodeURIComponent(makeToken(uid)) : ''}; ${flags}`);
}
const userById = db.prepare('SELECT id, pseudo, role FROM users WHERE id = ?');
function loadUser(req, _res, next) { const id = readToken(req); req.user = id ? userById.get(id) || null : null; next(); }
const auth = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Connexion requise' });
const opener = (req, res, next) => ['opener', 'admin'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Réservé aux ouvreurs' });
const admin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Réservé aux administrateurs' });

const tries = new Map(); // anti brute-force simple, par IP
function throttle(req, res, next) {
  const k = req.ip, t = Date.now(), r = tries.get(k) || { n: 0, t };
  if (t - r.t > 10 * 60 * 1000) { r.n = 0; r.t = t; }
  if (++r.n > 15) return res.status(429).json({ error: 'Trop de tentatives, réessayez dans quelques minutes' });
  tries.set(k, r); next();
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
app.use(loadUser);
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/register', throttle, (req, res) => {
  const pseudo = String(req.body.pseudo || '').trim(), pw = String(req.body.password || '');
  if (!/^[\p{L}\p{N}_.-]{3,20}$/u.test(pseudo)) return res.status(400).json({ error: 'Pseudo : 3 à 20 caractères (lettres, chiffres, _ . -)' });
  if (pw.length < 6) return res.status(400).json({ error: 'Mot de passe : 6 caractères minimum' });
  if (db.prepare('SELECT 1 FROM users WHERE pseudo = ?').get(pseudo)) return res.status(409).json({ error: 'Ce pseudo est déjà pris' });
  const first = db.prepare('SELECT COUNT(*) n FROM users').get().n === 0; // le premier inscrit est administrateur
  const id = db.prepare('INSERT INTO users(pseudo, hash, role, created_at) VALUES(?,?,?,?)')
    .run(pseudo, bcrypt.hashSync(pw, 10), first ? 'admin' : 'user', now()).lastInsertRowid;
  db.prepare('INSERT OR REPLACE INTO notif_reads(user_id, last_id) SELECT ?, COALESCE(MAX(id), 0) FROM notifications').run(id); // un nouveau membre ne voit pas l'ancien fil comme « non lu »
  setCookie(req, res, id);
  res.json({ user: userById.get(id) });
});
app.post('/api/login', throttle, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE pseudo = ?').get(String(req.body.pseudo || '').trim());
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.hash)) return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect' });
  setCookie(req, res, u.id);
  res.json({ user: { id: u.id, pseudo: u.pseudo, role: u.role } });
});
app.post('/api/logout', (req, res) => { setCookie(req, res, null); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ user: req.user }));
app.put('/api/me/pseudo', auth, wrap((req, res) => { // changer de pseudo
  const pseudo = String(req.body.pseudo || '').trim(), old = req.user.pseudo;
  need(/^[\p{L}\p{N}_.-]{3,20}$/u.test(pseudo), 'Pseudo : 3 à 20 caractères (lettres, chiffres, _ . -)');
  if (pseudo !== old) {
    const taken = db.prepare('SELECT id FROM users WHERE pseudo = ?').get(pseudo); // insensible à la casse
    need(!taken || taken.id === req.user.id, 'Ce pseudo est déjà pris', 409);
    db.transaction(() => {
      db.prepare('UPDATE users SET pseudo = ? WHERE id = ?').run(pseudo, req.user.id);
      db.prepare('UPDATE voies SET setter = ? WHERE setter = ? COLLATE NOCASE').run(pseudo, old); // les voies ouvertes sous l'ancien pseudo suivent
    })();
  }
  res.json({ user: userById.get(req.user.id) });
}));
app.put('/api/me/role', auth, (req, res) => { // chacun choisit entre grimpeur et ouvreur
  if (req.user.role === 'admin') return res.status(400).json({ error: 'Les administrateurs changent de rôle depuis l’onglet Club' });
  if (!['user', 'opener'].includes(req.body.role)) return res.status(400).json({ error: 'Rôle invalide' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(req.body.role, req.user.id);
  res.json({ user: userById.get(req.user.id) });
});
app.delete('/api/me', auth, throttle, (req, res) => { // suppression du compte (cascade : statuts, sessions, ascensions, commentaires, votes)
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(req.body.password || ''), u.hash)) return res.status(403).json({ error: 'Mot de passe incorrect' });
  if (u.role === 'admin' && db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin'").get().n === 1)
    return res.status(400).json({ error: 'Vous êtes le seul administrateur : nommez-en un autre (onglet Club) avant de supprimer votre compte' });
  const myVideos = db.prepare('SELECT file FROM videos WHERE user_id = ?').all(u.id).map(x => x.file);
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  rmFiles(myVideos);
  setCookie(req, res, null);
  res.json({ ok: true });
});

// ---------- Topo ----------
const voieById = id => db.prepare('SELECT * FROM voies WHERE id = ?').get(id);
const activeSession = uid => db.prepare('SELECT * FROM sessions WHERE user_id = ? AND ended_at IS NULL').get(uid);

app.get('/api/topo', auth, (req, res) => {
  const uid = req.user.id;
  champ.closeMonths();
  ach.evaluate(uid);
  const total = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  const map = (sql, ...a) => Object.fromEntries(db.prepare(sql).all(...a).map(r => [r.k, r.n]));
  const done = map(`SELECT voie_id k, COUNT(*) n FROM statuses WHERE status IN (${DONE_SQL}) GROUP BY voie_id`);
  const vals = map('SELECT voie_id k, COUNT(*) n FROM validations GROUP BY voie_id');
  const vids = map('SELECT voie_id k, COUNT(*) n FROM videos GROUP BY voie_id');
  const clm = map('SELECT voie_id k, COUNT(DISTINCT user_id) n FROM climbs WHERE voie_id IS NOT NULL GROUP BY voie_id');
  const myDone = new Set(db.prepare('SELECT DISTINCT voie_id FROM climbs WHERE user_id = ? AND voie_id IS NOT NULL').all(uid).map(r => r.voie_id)), scored = champ.scoredSet(uid);
  const myVals = new Set(db.prepare('SELECT voie_id FROM validations WHERE user_id = ?').all(uid).map(r => r.voie_id));
  const contests = {};
  db.prepare("SELECT c.voie_id, c.grade, COUNT(*) n, SUM(c.user_id = ?) me, GROUP_CONCAT(u.pseudo, ',') voters FROM contests c JOIN users u ON u.id = c.user_id GROUP BY c.voie_id, c.grade ORDER BY n DESC, c.grade").all(uid)
    .forEach(r => (contests[r.voie_id] ||= []).push({ grade: r.grade, n: r.n, me: !!r.me, voters: r.voters.split(',').sort((a, b) => a.localeCompare(b, 'fr')) })); // voters : pseudos de ceux qui ont voté cette cotation
  const lead = list => { // cotation la plus votée (à égalité : la plus basse)
    if (!list || !list.length) return null;
    const max = Math.max(...list.map(c => c.n));
    return list.filter(c => c.n === max).sort((a, b) => gi(a.grade) - gi(b.grade))[0].grade;
  };
  const voies = {}, tagsOf = {};
  db.prepare('SELECT voie_id, tag FROM voie_tags').all().forEach(r => (tagsOf[r.voie_id] ||= []).push(r.tag));
  db.prepare('SELECT * FROM voies ORDER BY id').all().forEach(v => (voies[v.relais_id] ||= []).push({
    id: v.id, color: v.color, grade: v.grade, name: v.name, setter: v.setter, tags: (tagsOf[v.id] || []).sort((a, b) => TAG_KEYS.indexOf(a) - TAG_KEYS.indexOf(b)),
    pct: total ? Math.round((done[v.id] || 0) / total * 100) : 0,
    validations: vals[v.id] || 0, videos: vids[v.id] || 0, ...champ.valueInfo(v.grade === 'NC' ? lead(contests[v.id]) || 'NC' : v.grade, (clm[v.id] || 0) - (myDone.has(v.id) ? 1 : 0)), scored: scored.has(v.id), vme: myVals.has(v.id), contests: contests[v.id] || []
  }));
  const relais = db.prepare('SELECT * FROM relais ORDER BY num').all().map(r => ({
    id: r.id, num: r.num, voies: voies[r.id] || [],
    photo: r.photo ? `/media/${r.photo}` : null, photo_mine: !!r.photo && r.photo_by === uid }));
  const my = Object.fromEntries(db.prepare('SELECT voie_id, status FROM statuses WHERE user_id = ?').all(uid).map(r => [r.voie_id, r.status])); // meilleur statut
  const first = Object.fromEntries(db.prepare('SELECT voie_id, status FROM voie_first WHERE user_id = ?').all(uid).map(r => [r.voie_id, r.status])); // première réalisation de chaque voie
  const tries = Object.fromEntries(db.prepare('SELECT voie_id, n FROM voie_tries WHERE user_id = ?').all(uid).map(r => [r.voie_id, r.n]));
  const s = activeSession(uid);
  const myStyle = Object.fromEntries(db.prepare('SELECT voie_id, style FROM statuses WHERE user_id = ? AND style IS NOT NULL').all(uid).map(r => [r.voie_id, r.style]));
  const sessStyle = {};
  if (s) for (const r of db.prepare('SELECT voie_id, style FROM ascents WHERE session_id = ? AND voie_id IS NOT NULL ORDER BY id').all(s.id)) { if (r.style) sessStyle[r.voie_id] = r.style; else delete sessStyle[r.voie_id]; }
  const sess = s ? Object.fromEntries(db.prepare('SELECT voie_id, status FROM ascents WHERE session_id = ? AND voie_id IS NOT NULL ORDER BY id').all(s.id).map(r => [r.voie_id, r.status])) : {}; // statuts de la session en cours
  res.json({ relais, my, first, sess, myStyle, sessStyle, tries, unread: unreadCount(uid), tagDefs: TAG_DEFS.map(c => ({ key: c.key, label: c.label, tags: c.tags.map(([k, l]) => ({ k, l })) })), ach: ach.unseen(uid), champ: champ.unseen(uid), session: s ? { id: s.id } : null, total, limits: { photo: MAX_PHOTO_MB, video: MAX_VIDEO_MB } });
});

app.post('/api/relais', auth, opener, (req, res) => {
  const used = new Set(db.prepare('SELECT num FROM relais').all().map(r => r.num));
  let num = 1; while (used.has(num)) num++; // le plus petit numéro libre : recréer le relais 25 supprimé redonne bien le 25
  const id = db.prepare('INSERT INTO relais(num) VALUES(?)').run(num).lastInsertRowid;
  res.json({ id, num });
});
app.put('/api/relais/:id', auth, opener, wrap((req, res) => { // changer le numéro d'un relais (échange possible si le numéro est déjà pris)
  const r = db.prepare('SELECT * FROM relais WHERE id = ?').get(req.params.id);
  need(r, 'Relais introuvable', 404);
  const num = Number(req.body.num);
  need(Number.isInteger(num) && num >= 1 && num <= 999, 'Numéro invalide (entier de 1 à 999)');
  if (num === r.num) return res.json({ ok: true });
  const other = db.prepare('SELECT * FROM relais WHERE num = ?').get(num);
  if (!other) { db.prepare('UPDATE relais SET num = ? WHERE id = ?').run(num, r.id); return res.json({ ok: true }); }
  need(req.body.swap, `Le relais ${num} existe déjà`, 409);
  db.transaction(() => { // la contrainte d'unicité impose de passer par un numéro provisoire
    db.prepare('UPDATE relais SET num = -1 WHERE id = ?').run(other.id);
    db.prepare('UPDATE relais SET num = ? WHERE id = ?').run(num, r.id);
    db.prepare('UPDATE relais SET num = ? WHERE id = ?').run(r.num, other.id);
  })();
  res.json({ ok: true, swapped: true });
}));
app.delete('/api/relais/:id', auth, opener, (req, res) => { // supprime aussi la photo du relais et les vidéos de ses voies
  const r = db.prepare('SELECT photo FROM relais WHERE id = ?').get(req.params.id);
  db.prepare('SELECT * FROM voies WHERE relais_id = ?').all(req.params.id).forEach(v => notifyMerged('voie_deleted', req.user.id, null, voieSnap(v)));
  const files = [r && r.photo, ...db.prepare('SELECT f.file FROM videos f JOIN voies v ON v.id = f.voie_id WHERE v.relais_id = ?').all(req.params.id).map(x => x.file)];
  db.prepare('DELETE FROM relais WHERE id = ?').run(req.params.id);
  rmFiles(files);
  res.json({ ok: true });
});

function cleanVoie(b) {
  const color = COLORS.includes(b.color) ? b.color : null, grade = (b.grade === 'NC' || GRADES.includes(b.grade)) ? b.grade : null; // « NC » = voie non cotée
  if (!color || !grade) return null;
  // tags : absents de la requête = on ne touche pas aux tags existants ; sinon liste remplacée (clés inconnues ignorées)
  const tags = Array.isArray(b.tags) ? [...new Set(b.tags.filter(t => TAG_KEYS.includes(t)))] : undefined;
  return { color, grade, name: String(b.name || '').trim().slice(0, 40), setter: String(b.setter || '').trim().slice(0, 30), tags };
}
function setTags(voieId, tags) {
  db.prepare('DELETE FROM voie_tags WHERE voie_id = ?').run(voieId);
  tags.forEach(t => db.prepare('INSERT INTO voie_tags(voie_id, tag) VALUES(?,?)').run(voieId, t));
}
app.post('/api/relais/:id/voies', auth, opener, (req, res) => {
  const c = cleanVoie(req.body);
  if (!c) return res.status(400).json({ error: 'Couleur ou cotation invalide' });
  if (!db.prepare('SELECT 1 FROM relais WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Relais introuvable' });
  const id = db.prepare('INSERT INTO voies(relais_id, color, grade, name, setter, created_at) VALUES(?,?,?,?,?,?)')
    .run(req.params.id, c.color, c.grade, c.name, c.setter, now()).lastInsertRowid;
  syncOpening(id, c.setter);
  setTags(id, c.tags || []);
  notifyMerged('voie_added', req.user.id, id, { grade: c.grade, color: c.color, name: c.name, rel: db.prepare('SELECT num FROM relais WHERE id = ?').get(req.params.id).num });
  res.json({ id });
});
app.put('/api/voies/:id', auth, opener, (req, res) => {
  const v = voieById(req.params.id), c = cleanVoie(req.body);
  if (!v) return res.status(404).json({ error: 'Voie introuvable' });
  if (!c) return res.status(400).json({ error: 'Couleur ou cotation invalide' });
  db.transaction(() => {
    db.prepare('UPDATE voies SET color=?, grade=?, name=?, setter=? WHERE id=?').run(c.color, c.grade, c.name, c.setter, v.id);
    if (c.tags !== undefined) setTags(v.id, c.tags);
    syncOpening(v.id, c.setter);
    if (c.grade !== v.grade) { // la cotation a changé : on repart de zéro côté validations / contestations (et votes d'une voie non cotée)
      db.prepare('DELETE FROM validations WHERE voie_id = ?').run(v.id);
      db.prepare('DELETE FROM contests WHERE voie_id = ?').run(v.id);
      if (v.grade === 'NC') { // la voie vient d'être cotée : les réussites déjà enregistrées prennent sa cotation
        db.prepare("UPDATE climbs SET grade = ? WHERE voie_id = ? AND grade = 'NC'").run(c.grade, v.id);
        db.prepare("UPDATE ascents SET grade = ? WHERE voie_id = ? AND grade = 'NC'").run(c.grade, v.id);
      }
    }
  })();
  if (c.grade !== v.grade) notify('grade_changed', req.user.id, v.id, { from: v.grade, to: c.grade, color: c.color, name: c.name, rel: voieSnap(v).rel });
  res.json({ ok: true });
});
app.delete('/api/voies/:id', auth, opener, (req, res) => { // supprime ses vidéos ET la photo de son relais
  const v = voieById(req.params.id);
  if (!v) return res.status(404).json({ error: 'Voie introuvable' });
  notifyMerged('voie_deleted', req.user.id, null, voieSnap(v)); // avant la suppression, pour garder cotation, couleur et relais
  const photo = db.prepare('SELECT photo FROM relais WHERE id = ?').get(v.relais_id);
  const files = [photo && photo.photo, ...db.prepare('SELECT file FROM videos WHERE voie_id = ?').all(v.id).map(x => x.file)];
  db.transaction(() => {
    db.prepare('DELETE FROM voies WHERE id = ?').run(v.id);
    db.prepare('UPDATE relais SET photo = NULL, photo_by = NULL WHERE id = ?').run(v.relais_id);
  })();
  rmFiles(files);
  res.json({ ok: true });
});

// ---------- Interactions grimpeur ----------
function addAscent(sessionId, uid, v, status, at, style) {
  db.prepare('INSERT INTO ascents(user_id, session_id, voie_id, grade, color, status, created_at, style) VALUES(?,?,?,?,?,?,?,?)')
    .run(uid, sessionId, v.id, v.grade, v.color, status, at || now(), style || null);
}
// Actions du grimpeur : fonctions communes à l'API directe et à la synchronisation hors ligne (/api/sync).
// `at` = date réelle de l'action (utile quand elle a été faite sans réseau).
function getVoie(id) { const v = voieById(id); need(v, 'Voie introuvable', 404); return v; }
// Pendant une session, chaque voie a son propre statut (remis à zéro à chaque session) : il est enregistré dans les ascensions de la session.
function sessionStatus(uid, v, s, st, at) {
  const rows = db.prepare('SELECT id, status FROM ascents WHERE session_id = ? AND voie_id = ? ORDER BY id').all(s.id, v.id);
  const last = rows[rows.length - 1], prev = last ? last.status : null;
  if (!st) { // décocher : on retire la voie de la session (et les réussites qu'elle avait enregistrées)
    const wins = rows.filter(r => isDone(r.status)).length;
    db.prepare('DELETE FROM ascents WHERE session_id = ? AND voie_id = ?').run(s.id, v.id);
    if (wins) db.prepare('DELETE FROM climbs WHERE id IN (SELECT id FROM climbs WHERE user_id = ? AND voie_id = ? ORDER BY id DESC LIMIT ?)').run(uid, v.id, wins);
    return;
  }
  if (last) db.prepare('UPDATE ascents SET status = ? WHERE id = ?').run(st, last.id); else addAscent(s.id, uid, v, st, at);
  syncClimb(uid, v, prev, st, at);
  if (isDone(st) && !isDone(prev)) champ.scoreClimb(uid, v, st, s.id, at); // points enregistrés à la validation de la réussite
}
const doStatus = db.transaction((uid, voieId, st, at) => {
  const v = getVoie(voieId), s = activeSession(uid);
  need(!st || STATUSES.includes(st), 'Statut invalide');
  if (st) { const f = firstOf(uid, v.id); need(!blockedFor(f, s ? 'session' : 'best').includes(st), `« ${STATUS_LABEL[st]} » est impossible : la première réalisation de cette voie compte (« ${STATUS_LABEL[f]} »)`); }
  if (s) return sessionStatus(uid, v, s, st || null, at);
  // Hors session : correction directe du meilleur statut (la « sortie avec chute » ne se note que pendant une session)
  need(st !== 'chute', 'La « sortie avec chute » se note pendant une session');
  const prev = (db.prepare('SELECT status FROM statuses WHERE user_id = ? AND voie_id = ?').get(uid, v.id) || {}).status;
  if (!st) {
    db.prepare('DELETE FROM statuses WHERE user_id = ? AND voie_id = ?').run(uid, v.id);
    db.prepare('DELETE FROM voie_first WHERE user_id = ? AND voie_id = ?').run(uid, v.id); // on retire tout : la voie redevient « jamais faite »
    return syncClimb(uid, v, prev, null, at);
  }
  db.prepare(`INSERT INTO statuses(user_id, voie_id, status, updated_at, worked_at) VALUES(?,?,?,?,?)
    ON CONFLICT(user_id, voie_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at,
      worked_at = COALESCE(statuses.worked_at, excluded.worked_at)`).run(uid, v.id, st, at, st === 'travail' ? at : null);
  syncClimb(uid, v, prev, st, at);
  db.prepare('INSERT OR IGNORE INTO voie_first(user_id, voie_id, status, session_id, created_at) VALUES(?,?,?,NULL,?)').run(uid, v.id, st, at);
  // Hors session : aucun point de championnat (les points ne s'obtiennent que pendant une session ouverte)
});
const doTries = db.transaction((uid, voieId, tries) => { // compteur d'essais (cumulé sur toutes les sessions)
  const v = getVoie(voieId), n = Math.max(0, Math.min(99, parseInt(tries, 10) || 0));
  db.prepare('INSERT INTO voie_tries(user_id, voie_id, n) VALUES(?,?,?) ON CONFLICT(user_id, voie_id) DO UPDATE SET n = excluded.n').run(uid, v.id, n);
});
const doRepeat = db.transaction((uid, voieId, at) => { // « refaite pendant la session »
  const v = getVoie(voieId), s = activeSession(uid);
  const last = s && db.prepare('SELECT status, style FROM ascents WHERE session_id = ? AND voie_id = ? ORDER BY id DESC LIMIT 1').get(s.id, v.id);
  need(last && isDone(last.status), 'Une réussite pendant la session est nécessaire');
  addAscent(s.id, uid, v, last.status, at, last.style);
  addClimb(uid, v, last.status, at);
});
const doStyle = db.transaction((uid, voieId, style) => { // en tête / en moulinette : style de la session en cours, ou du meilleur statut hors session
  const v = getVoie(voieId), s = activeSession(uid);
  need(style === null || STYLES.includes(style), 'Style invalide');
  if (s) {
    need(db.prepare('UPDATE ascents SET style = ? WHERE session_id = ? AND voie_id = ?').run(style, s.id, v.id).changes, 'Choisissez d’abord un statut');
    return;
  }
  need(db.prepare('UPDATE statuses SET style = ? WHERE user_id = ? AND voie_id = ?').run(style, uid, v.id).changes, 'Choisissez d’abord un statut');
});
const doValidate = db.transaction((uid, voieId) => { // une seule voix par personne : validation OU contestation
  const v = getVoie(voieId);
  need(v.grade !== 'NC', 'Voie non cotée : votez pour sa cotation');
  if (db.prepare('SELECT 1 FROM validations WHERE user_id = ? AND voie_id = ?').get(uid, v.id))
    db.prepare('DELETE FROM validations WHERE user_id = ? AND voie_id = ?').run(uid, v.id);
  else {
    db.prepare('INSERT INTO validations(user_id, voie_id) VALUES(?,?)').run(uid, v.id);
    db.prepare('DELETE FROM contests WHERE user_id = ? AND voie_id = ?').run(uid, v.id);
  }
});
const doContest = db.transaction((uid, voieId, g) => {
  const v = getVoie(voieId);
  const unrated = v.grade === 'NC'; // voie non cotée : la contestation devient un vote pour la cotation
  need(GRADES.includes(g) && (unrated || g !== v.grade), 'Cotation proposée invalide');
  const cur = db.prepare('SELECT grade FROM contests WHERE user_id = ? AND voie_id = ?').get(uid, v.id);
  db.prepare('DELETE FROM contests WHERE user_id = ? AND voie_id = ?').run(uid, v.id);
  if (!cur || cur.grade !== g) { // re-cliquer sur sa propre proposition retire sa voix
    db.prepare('INSERT INTO contests(user_id, voie_id, grade) VALUES(?,?,?)').run(uid, v.id, g);
    db.prepare('DELETE FROM validations WHERE user_id = ? AND voie_id = ?').run(uid, v.id);
    if (!unrated) { // les votes sur une voie non cotée ne notifient pas le club (ce serait trop bavard)
      db.prepare("DELETE FROM notifications WHERE type = 'contest' AND actor_id = ? AND voie_id = ?").run(uid, v.id); // une seule notification par membre et par voie
      notify('contest', uid, v.id, { ...voieSnap(v), proposed: g });
    }
  }
});
const doComment = db.transaction((uid, voieId, text, at) => {
  const t = String(text || '').trim().slice(0, 500);
  need(t, 'Commentaire vide');
  const v = getVoie(voieId);
  db.prepare('INSERT INTO comments(voie_id, user_id, text, created_at) VALUES(?,?,?,?)').run(v.id, uid, t, at);
  notify('comment', uid, v.id, { ...voieSnap(v), text: t.slice(0, 100) });
});
const doSessionStart = db.transaction((uid, at) => { if (!activeSession(uid)) db.prepare('INSERT INTO sessions(user_id, started_at) VALUES(?,?)').run(uid, at); });
const doSessionEnd = db.transaction((uid, at) => {
  const s = activeSession(uid);
  if (!s) return;
  const rows = db.prepare('SELECT voie_id, status, style FROM ascents WHERE session_id = ? AND voie_id IS NOT NULL ORDER BY id').all(s.id);
  if (!db.prepare('SELECT COUNT(*) n FROM ascents WHERE session_id = ?').get(s.id).n) return void db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id);
  // Meilleur résultat de chaque voie dans la session (une chute compte comme « travail en cours » ; à statut égal, l'en-tête passe avant la moulinette)
  const best = new Map();
  for (const r of rows) {
    const m = r.status === 'chute' ? 'travail' : r.status, b = best.get(r.voie_id);
    if (!b || RANK[m] > RANK[b.m] || (RANK[m] === RANK[b.m] && sr(r.style) > sr(b.style))) best.set(r.voie_id, { m, style: r.style || null });
  }
  // Fusion dans le meilleur statut enregistré : il ne baisse jamais (à vue > flash > après travail > travail en cours)
  for (const [vid, { m, style }] of best) {
    const cur = db.prepare('SELECT status, style FROM statuses WHERE user_id = ? AND voie_id = ?').get(uid, vid);
    if (!cur) db.prepare('INSERT INTO statuses(user_id, voie_id, status, updated_at, worked_at, style) VALUES(?,?,?,?,?,?)').run(uid, vid, m, at, m === 'travail' ? at : null, style);
    else {
      if (RANK[m] > RANK[cur.status]) db.prepare('UPDATE statuses SET status = ?, style = ?, updated_at = ? WHERE user_id = ? AND voie_id = ?').run(m, style, at, uid, vid);
      else if (RANK[m] === RANK[cur.status] && sr(style) > sr(cur.style)) db.prepare('UPDATE statuses SET style = ? WHERE user_id = ? AND voie_id = ?').run(style, uid, vid);
      if (m === 'travail') db.prepare('UPDATE statuses SET worked_at = COALESCE(worked_at, ?) WHERE user_id = ? AND voie_id = ?').run(at, uid, vid);
    }
  }
  const firsts = new Map(); // premier statut noté pour chaque voie dans cette session
  for (const r of rows) if (!firsts.has(r.voie_id)) firsts.set(r.voie_id, r.status);
  for (const [vid, st] of firsts) db.prepare('INSERT OR IGNORE INTO voie_first(user_id, voie_id, status, session_id, created_at) VALUES(?,?,?,?,?)').run(uid, vid, st, s.id, at);
  db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(at, s.id);
});
const ok = (res) => res.json({ ok: true });
app.put('/api/voies/:id/status', auth, wrap((req, res) => { doStatus(req.user.id, req.params.id, req.body.status || null, now()); ok(res); }));
app.put('/api/voies/:id/style', auth, wrap((req, res) => { doStyle(req.user.id, req.params.id, req.body.style || null); ok(res); }));
app.put('/api/voies/:id/tries', auth, wrap((req, res) => { doTries(req.user.id, req.params.id, req.body.tries); ok(res); }));
app.post('/api/voies/:id/repeat', auth, wrap((req, res) => { doRepeat(req.user.id, req.params.id, now()); ok(res); }));
app.post('/api/voies/:id/validate', auth, wrap((req, res) => { doValidate(req.user.id, req.params.id); ok(res); }));
app.post('/api/voies/:id/contest', auth, wrap((req, res) => { doContest(req.user.id, req.params.id, req.body.grade); ok(res); }));
app.post('/api/voies/:id/comments', auth, wrap((req, res) => { doComment(req.user.id, req.params.id, req.body.text, now()); ok(res); }));
app.post('/api/sessions/start', auth, (req, res) => { doSessionStart(req.user.id, now()); ok(res); });
app.post('/api/sessions/end', auth, (req, res) => { doSessionEnd(req.user.id, now()); ok(res); });

// ---------- Synchronisation des actions faites hors ligne ----------
function applyAction(uid, a) {
  const at = stamp(a.at), id = a.voieId;
  switch (a.type) {
    case 'status': need(a.status === null || a.status === undefined || typeof a.status === 'string', 'Statut invalide'); return doStatus(uid, id, a.status || null, at);
    case 'tries': return doTries(uid, id, a.tries);
    case 'style': return doStyle(uid, id, a.style || null);
    case 'repeat': return doRepeat(uid, id, at);
    case 'validate': return doValidate(uid, id);
    case 'contest': return doContest(uid, id, a.grade);
    case 'comment': return doComment(uid, id, a.text, at);
    case 'session_start': return doSessionStart(uid, at);
    case 'session_end': return doSessionEnd(uid, at);
    default: throw new Fail('Type d’action inconnu');
  }
}
app.post('/api/sync', auth, (req, res) => {
  const uid = req.user.id, list = (Array.isArray(req.body.actions) ? req.body.actions : []).slice(0, 100);
  const seen = db.prepare('SELECT user_id FROM sync_actions WHERE id = ?'), mark = db.prepare('INSERT OR IGNORE INTO sync_actions(id, user_id, type, result, created_at) VALUES(?,?,?,?,?)');
  const results = list.map(a => {
    if (!a || typeof a !== 'object') return { id: '', status: 'rejected', error: 'Action invalide' };
    const id = String(a.id || '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { id, status: 'rejected', error: 'Identifiant invalide' };
    if (Number(a.uid) !== uid) return { id, status: 'wrong_user' }; // action d'un autre compte sur ce téléphone : on la garde sans l'appliquer
    const old = seen.get(id);
    if (old) return old.user_id === uid ? { id, status: 'duplicate' } : { id, status: 'rejected', error: 'Identifiant déjà utilisé' }; // déjà reçue : jamais comptée deux fois
    try {
      db.transaction(() => { applyAction(uid, a); mark.run(id, uid, String(a.type), 'applied', now()); })();
      return { id, status: 'applied' };
    } catch (e) {
      if (!(e instanceof Fail)) { console.error(e); return { id, status: 'error', error: 'Erreur serveur' }; } // le téléphone réessaiera
      mark.run(id, uid, String(a.type), 'rejected', now());
      return { id, status: 'rejected', error: e.message }; // ex. voie supprimée entre-temps
    }
  });
  res.json({ results });
});
app.get('/api/voies/:id/comments', auth, (req, res) => {
  if (!voieById(req.params.id)) return res.status(404).json({ error: 'Voie introuvable' });
  res.json({ comments: db.prepare(`SELECT c.id, c.user_id, u.pseudo, c.text, c.created_at FROM comments c JOIN users u ON u.id = c.user_id
    WHERE c.voie_id = ? ORDER BY c.id`).all(req.params.id)
    .map(c => ({ id: c.id, pseudo: c.pseudo, text: c.text, created_at: c.created_at, mine: c.user_id === req.user.id })) });
});

app.delete('/api/comments/:id', auth, (req, res) => { // l'auteur supprime le sien ; l'admin modère tous les commentaires
  const c = db.prepare('SELECT user_id FROM comments WHERE id = ?').get(req.params.id);
  if (!c) return res.json({ ok: true });
  if (c.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Vous ne pouvez supprimer que vos propres commentaires' });
  db.prepare('DELETE FROM comments WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
app.delete('/api/sessions/:id', auth, (req, res) => { // supprime la session et ses ascensions (les statuts des voies restent)
  const uid = req.user.id, sid = Number(req.params.id);
  const voies = db.prepare('SELECT DISTINCT voie_id FROM ascents WHERE session_id = ? AND user_id = ? AND voie_id IS NOT NULL').all(sid, uid).map(r => r.voie_id);
  db.prepare('DELETE FROM voie_first WHERE session_id = ? AND user_id = ?').run(sid, uid);
  db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(sid, uid);
  for (const vid of voies) { // la « première réalisation » repasse sur la plus ancienne session restante (ou disparaît)
    const row = db.prepare('SELECT a.status, a.session_id FROM ascents a JOIN sessions s ON s.id = a.session_id WHERE a.user_id = ? AND a.voie_id = ? AND s.ended_at IS NOT NULL ORDER BY s.started_at, a.id LIMIT 1').get(uid, vid);
    if (row) db.prepare('INSERT OR IGNORE INTO voie_first(user_id, voie_id, status, session_id, created_at) VALUES(?,?,?,?,?)').run(uid, vid, row.status, row.session_id, now());
  }
  res.json({ ok: true });
});

// ---------- Photos de relais & vidéos de voies (tous les inscrits peuvent envoyer) ----------
const isOpenerRole = u => ['opener', 'admin'].includes(u.role);
app.post('/api/relais/:id/photo', auth, uploadPhoto, (req, res) => {
  const f = req.file;
  if (!f) return res.status(400).json({ error: 'Aucun fichier reçu' });
  const r = db.prepare('SELECT photo FROM relais WHERE id = ?').get(req.params.id);
  if (!r) { rmFiles([f.filename]); return res.status(404).json({ error: 'Relais introuvable' }); }
  db.prepare('UPDATE relais SET photo = ?, photo_by = ? WHERE id = ?').run(f.filename, req.user.id, req.params.id);
  rmFiles([r.photo]); // l'ancienne photo est remplacée
  res.json({ ok: true });
});
app.delete('/api/relais/:id/photo', auth, (req, res) => {
  const r = db.prepare('SELECT photo, photo_by FROM relais WHERE id = ?').get(req.params.id);
  if (!r || !r.photo) return res.json({ ok: true });
  if (!isOpenerRole(req.user) && r.photo_by !== req.user.id) return res.status(403).json({ error: 'Seuls l’auteur de la photo et les ouvreurs peuvent la supprimer' });
  db.prepare('UPDATE relais SET photo = NULL, photo_by = NULL WHERE id = ?').run(req.params.id);
  rmFiles([r.photo]);
  res.json({ ok: true });
});
app.get('/api/voies/:id/videos', auth, (req, res) => {
  if (!voieById(req.params.id)) return res.status(404).json({ error: 'Voie introuvable' });
  res.json({ videos: db.prepare(`SELECT f.id, f.file, f.user_id, u.pseudo, f.created_at FROM videos f JOIN users u ON u.id = f.user_id
    WHERE f.voie_id = ? ORDER BY f.id`).all(req.params.id).map(f => ({ id: f.id, url: `/media/${f.file}`, pseudo: f.pseudo, created_at: f.created_at, mine: f.user_id === req.user.id })) });
});
app.post('/api/voies/:id/videos', auth, uploadVideo, (req, res) => {
  const f = req.file;
  if (!f) return res.status(400).json({ error: 'Aucun fichier reçu' });
  if (!voieById(req.params.id)) { rmFiles([f.filename]); return res.status(404).json({ error: 'Voie introuvable' }); }
  db.prepare('INSERT INTO videos(voie_id, user_id, file, created_at) VALUES(?,?,?,?)').run(req.params.id, req.user.id, f.filename, now());
  notify('video', req.user.id, Number(req.params.id), voieSnap(voieById(req.params.id)));
  res.json({ ok: true });
});
app.delete('/api/videos/:id', auth, (req, res) => {
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!v) return res.json({ ok: true });
  if (v.user_id !== req.user.id && !isOpenerRole(req.user)) return res.status(403).json({ error: 'Seuls l’auteur de la vidéo et les ouvreurs peuvent la supprimer' });
  db.prepare('DELETE FROM videos WHERE id = ?').run(v.id);
  rmFiles([v.file]);
  res.json({ ok: true });
});
// Les fichiers ne sont servis qu'aux inscrits connectés ; le nom est un identifiant aléatoire (jamais le nom d'origine)
app.get('/media/:file', auth, (req, res) => {
  if (!/^[a-f0-9]{32}\.(jpg|png|webp|mp4|mov|webm)$/.test(req.params.file)) return res.status(404).end();
  res.sendFile(req.params.file, { root: UPLOAD_DIR, headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' } },
    err => { if (err && !res.headersSent) res.status(404).end(); });
});

// ---------- Notifications ----------
app.get('/api/notifications', auth, (req, res) => {
  const uid = req.user.id, last = lastRead(uid);
  const items = db.prepare(`SELECT n.id, n.type, n.data, n.created_at, n.voie_id, u.pseudo actor, n.target_id, v.grade vg, v.color vc, r.num vrel FROM notifications n
    LEFT JOIN users u ON u.id = n.actor_id LEFT JOIN voies v ON v.id = n.voie_id LEFT JOIN relais r ON r.id = v.relais_id
    WHERE ${VISIBLE} ORDER BY n.id DESC LIMIT 50`).all({ uid })
    .map(x => ({ id: x.id, type: x.type, actor: x.actor, data: JSON.parse(x.data), created_at: x.created_at, unread: x.id > last, mine: x.target_id !== null, // mine : notification privée (ex. mon succès)
      voie: x.voie_id ? { id: x.voie_id, grade: x.vg, color: x.vc, rel: x.vrel } : null })); // voie vivante : on affiche ses données à jour
  res.json({ items, unread: unreadCount(uid) });
});
app.get('/api/notifications/count', auth, (req, res) => res.json({ unread: unreadCount(req.user.id) }));
app.post('/api/notifications/read', auth, (req, res) => {
  db.prepare('INSERT OR REPLACE INTO notif_reads(user_id, last_id) SELECT ?, COALESCE(MAX(id), 0) FROM notifications').run(req.user.id);
  res.json({ ok: true });
});

// ---------- Administration : message à tous les inscrits, effacement des voies ----------
app.post('/api/announce', auth, admin, wrap((req, res) => { // le message arrive dans les notifications de tous les autres membres
  const text = String(req.body.text || '').trim().slice(0, 500);
  need(text, 'Message vide');
  notify('message', req.user.id, null, { text });
  res.json({ ok: true, recipients: db.prepare('SELECT COUNT(*) n FROM users WHERE id != ?').get(req.user.id).n });
}));
// Effacer toutes les voies d'un coup (renouvellement du mur). Les relais et leur numérotation restent ; l'historique des réussites, les points, succès et médailles sont conservés.
app.delete('/api/voies', auth, admin, async (req, res) => {
  try {
    if (req.body.confirm !== 'EFFACER') return res.status(400).json({ error: 'Confirmation manquante : tapez EFFACER' });
    const n = db.prepare('SELECT COUNT(*) n FROM voies').get().n;
    if (!n) return res.json({ ok: true, deleted: 0 });
    // copie de sécurité de la base juste avant l'effacement (non comptée dans la rotation des sauvegardes quotidiennes)
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const dest = path.join(BACKUP_DIR, `topo-avant-effacement-${now().replace(/[:.]/g, '-')}.db`);
    await db.backup(dest + '.tmp');
    const copy = new Database(dest + '.tmp'); copy.pragma('journal_mode = DELETE'); copy.close();
    fs.renameSync(dest + '.tmp', dest);
    const files = [...db.prepare('SELECT file FROM videos').all().map(r => r.file), ...db.prepare('SELECT photo FROM relais WHERE photo IS NOT NULL').all().map(r => r.photo)];
    db.transaction(() => {
      db.prepare('DELETE FROM voies').run(); // statuts, votes, commentaires, vidéos, tags… partent avec (ON DELETE CASCADE)
      db.prepare('UPDATE relais SET photo = NULL, photo_by = NULL').run(); // règle habituelle : la photo d'un relais disparaît quand ses voies sont supprimées
      notify('voies_cleared', req.user.id, null, { n });
    })();
    rmFiles(files);
    console.log(`Toutes les voies effacées (${n}) par ${req.user.pseudo} — copie : ${dest}`);
    res.json({ ok: true, deleted: n });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Effacement impossible' }); }
});

// ---------- Championnat mensuel ----------
app.get('/api/championship', auth, (req, res) => res.json(champ.championship(req.user.id)));
app.get('/api/hall', auth, (_req, res) => res.json({ records: champ.hall() }));
app.post('/api/championship/seen', auth, (req, res) => { champ.markSeen(req.user.id); res.json({ ok: true }); });
// ---------- Succès ----------
app.get('/api/achievements', auth, (req, res) => {
  const list = ach.list(req.user.id);
  res.json({ list, unlocked: list.filter(a => a.done).length, total: list.length });
});
app.post('/api/achievements/seen', auth, (req, res) => { ach.markSeen(req.user.id); res.json({ ok: true }); });

// ---------- Sessions & stats ----------

// Cotations « réalisées » (statuts actuels + historique des ascensions), par utilisateur
function doneGrades() {
  return db.prepare(`SELECT s.user_id uid, v.grade FROM statuses s JOIN voies v ON v.id = s.voie_id WHERE s.status IN (${DONE_SQL})
    UNION ALL SELECT user_id, grade FROM ascents WHERE status IN (${DONE_SQL})`).all();
}
const bestOf = rows => rows.reduce((b, r) => (gi(r.grade) > gi(b) ? r.grade : b), null);

app.get('/api/profile', auth, (req, res) => {
  const uid = req.user.id;
  const counts = Object.fromEntries(STATUSES.map(s => [s, 0]));
  db.prepare('SELECT status, COUNT(*) n FROM statuses WHERE user_id = ? GROUP BY status').all(uid).forEach(r => counts[r.status] = r.n);
  const asc = db.prepare(`SELECT COUNT(*) n FROM ascents WHERE user_id = ? AND status IN (${DONE_SQL})`).get(uid).n;
  const top = db.prepare(`SELECT a.grade, a.color, r.num rel, COUNT(*) n FROM ascents a JOIN voies v ON v.id = a.voie_id JOIN relais r ON r.id = v.relais_id
    WHERE a.user_id = ? AND a.status IN (${DONE_SQL}) GROUP BY a.voie_id ORDER BY n DESC, a.id DESC LIMIT 5`).all(uid);
  const best = bestOf(doneGrades().filter(r => r.uid === uid));
  const sessions = db.prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY started_at DESC LIMIT 1000').all(uid);
  const byS = {};
  if (sessions.length) db.prepare(`SELECT a.session_id, a.voie_id, a.grade, a.color, a.status, a.style, r.num rel FROM ascents a LEFT JOIN voies v ON v.id = a.voie_id LEFT JOIN relais r ON r.id = v.relais_id
    WHERE a.session_id IN (${sessions.map(s => s.id).join(',')}) ORDER BY a.id`)
    .all().forEach(a => (byS[a.session_id] ||= []).push(a));
  const out = sessions.map(s => ({ id: s.id, started: s.started_at, ended: s.ended_at, asc: byS[s.id] || [] }));
  res.json({
    champ: champ.mine(uid), stats: { asc, done: DONE.reduce((n, s) => n + counts[s], 0), best, counts, top },
    session: out.find(s => !s.ended) || null, sessions: out.filter(s => s.ended)
  });
});

app.get('/api/club', auth, (_req, res) => {
  const rows = doneGrades();
  const ascN = Object.fromEntries(db.prepare(`SELECT user_id k, COUNT(*) n FROM ascents WHERE status IN (${DONE_SQL}) GROUP BY user_id`).all().map(r => [r.k, r.n]));
  const achN = Object.fromEntries(db.prepare('SELECT user_id k, COUNT(*) n FROM user_achievements GROUP BY user_id').all().map(r => [r.k, r.n]));
  const users = db.prepare('SELECT id, pseudo FROM users').all().map(u => ({
    id: u.id, pseudo: u.pseudo, best: bestOf(rows.filter(r => r.uid === u.id)), asc: ascN[u.id] || 0, ach: achN[u.id] || 0 }));
  const nV = db.prepare('SELECT COUNT(*) n FROM voies').get().n;
  const nDone = db.prepare(`SELECT COUNT(*) n FROM statuses WHERE status IN (${DONE_SQL})`).get().n;
  const doneBy = Object.fromEntries(db.prepare(`SELECT voie_id k, COUNT(*) n FROM statuses WHERE status IN (${DONE_SQL}) GROUP BY voie_id`).all().map(r => [r.k, r.n]));
  const hard = db.prepare("SELECT v.id, v.grade, v.color, r.num rel FROM voies v JOIN relais r ON r.id = v.relais_id WHERE v.grade != 'NC'").all()
    .sort((a, b) => gi(b.grade) - gi(a.grade)).slice(0, 5)
    .map(v => ({ ...v, pct: users.length ? Math.round((doneBy[v.id] || 0) / users.length * 100) : 0 }));
  res.json({ users, hard, voies: nV, avg: nV && users.length ? Math.round(nDone / (nV * users.length) * 100) : 0 });
});

// ---------- Administration ----------
app.get('/api/users', auth, admin, (_req, res) => res.json({ users: db.prepare('SELECT id, pseudo, role FROM users ORDER BY pseudo').all() }));
app.put('/api/users/:id/role', auth, admin, (req, res) => {
  const role = req.body.role;
  if (!['user', 'opener', 'admin'].includes(role)) return res.status(400).json({ error: 'Rôle invalide' });
  if (Number(req.params.id) === req.user.id && role !== 'admin') return res.status(400).json({ error: 'Vous ne pouvez pas retirer votre propre rôle administrateur' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);
  res.json({ ok: true });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Route inconnue' }));
app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: 'Erreur serveur' }); });
app.listen(PORT, () => console.log(`Topo du mur sur http://localhost:${PORT}`));
