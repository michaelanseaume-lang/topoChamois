'use strict';
// Analyse du grimpeur : forces / faiblesses (d'après les tags des voies) et séance suggérée.
// Fonctions pures : elles ne lisent que les données déjà chargées dans l'appli (topo + profil), donc elles marchent aussi hors ligne.
(function (root) {
  const GR = ['4', '5', '6', '7', '8'].flatMap(n => ['a', 'a+', 'b', 'b+', 'c', 'c+'].map(l => n + l));
  const gi = g => GR.indexOf(g);
  const DONE = ['avue', 'flash', 'apres'];
  const W = { avue: 1, flash: 0.9, apres: 0.6, travail: 0.25 }; // poids d'un résultat dans le calcul d'aisance
  const MIN_N = 3; // nombre minimum de voies tentées pour juger une caractéristique
  const flat = topo => topo.relais.flatMap(r => r.voies.map(v => ({ ...v, rel: r.num })));
  const rng = seed => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const hash = str => { let h = 2166136261; for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

  // ---------- Forces et faiblesses ----------
  function skills(topo, profile) {
    const voies = flat(topo).filter(v => gi(v.grade) >= 0); // hors voies non cotées
    const my = topo.my || {};
    const tried = voies.filter(v => my[v.id]);
    const ref = tried.filter(v => DONE.includes(my[v.id])).concat(tried.filter(v => !DONE.includes(my[v.id])));
    const doneG = tried.filter(v => DONE.includes(my[v.id])).map(v => gi(v.grade));
    const base = doneG.length ? doneG : tried.map(v => gi(v.grade));
    const level = base.length ? base.reduce((a, b) => a + b, 0) / base.length : 0;
    // une réussite sur une voie plus dure que son niveau moyen pèse plus lourd (et une voie facile, moins)
    const dif = v => Math.min(2, Math.max(0.5, 1 + 0.15 * (gi(v.grade) - level)));
    const score = list => { const d = list.reduce((a, v) => a + dif(v), 0); return d ? Math.round(list.reduce((a, v) => a + W[my[v.id]] * dif(v), 0) / d * 100) : null; };
    // pratique : nombre de passages en session (réussis ou non) sur chaque voie
    const rows = [...((profile && profile.sessions) || []), ...(profile && profile.session ? [profile.session] : [])].flatMap(s => s.asc || []);
    const perVoie = {}; rows.forEach(r => { if (r.voie_id) perVoie[r.voie_id] = (perVoie[r.voie_id] || 0) + 1; });
    const tagged = voies.filter(v => (v.tags || []).length);
    const totalRows = tagged.reduce((a, v) => a + (perVoie[v.id] || 0), 0);
    const passages = list => list.reduce((a, v) => a + (perVoie[v.id] || 0), 0);
    const tags = [];
    for (const def of (topo.tagDefs || [])) for (const t of def.tags) {
      const wall = tagged.filter(v => v.tags.includes(t.k)), tr = wall.filter(v => my[v.id]);
      const expect = tagged.length ? wall.length / tagged.length : 0, share = totalRows ? passages(wall) / totalRows : 0;
      tags.push({ k: t.k, label: t.l, cat: def.key, catLabel: def.label, n: tr.length, wall: wall.length,
        score: tr.length >= MIN_N ? score(tr) : null, ratio: totalRows >= 10 && expect ? +(share / expect).toFixed(2) : null }); // ratio : > 1 = pratiqué plus que sa part du mur
    }
    const group = (label, keys) => { const wall = tagged.filter(v => v.tags.some(t => keys.includes(t))), tr = wall.filter(v => my[v.id]); return { label, n: tr.length, passages: passages(wall), score: tr.length >= MIN_N ? score(tr) : null }; };
    const duel = (title, a, b) => {
      let verdict = 'Pas assez de voies tentées (3 minimum de chaque côté) pour comparer.', winner = null;
      if (a.score !== null && b.score !== null) {
        const d = a.score - b.score;
        if (Math.abs(d) < 8) verdict = 'Vous êtes à l’aise des deux côtés : profil équilibré.';
        else { winner = d > 0 ? 'a' : 'b'; verdict = `Vous êtes plus à l’aise en ${(d > 0 ? a : b).label.toLowerCase()}.`; }
      }
      return { title, a, b, winner, verdict };
    };
    const scored = tags.filter(t => t.score !== null).sort((x, y) => y.score - x.score);
    const strengths = scored.filter(t => t.score >= 65).slice(0, 3);
    const weaknesses = scored.filter(t => t.score <= 50 && !strengths.includes(t)).slice(-3).reverse();
    const unexplored = tags.filter(t => t.n < MIN_N && t.wall >= MIN_N).slice(0, 4);
    return { enough: tried.filter(v => (v.tags || []).length).length >= 5, tags, strengths, weaknesses, unexplored, level: Math.round(level),
      duels: [duel('Dalle ou dévers ?', group('Dalle', ['dalle']), group('Dévers', ['devers'])),
        duel('Placement ou force ?', group('Placement du corps', ['placement']), group('Force (haut du corps, bas du corps, gainage)', ['haut', 'bas', 'gainage']))] };
  }

  // ---------- Séance suggérée (facultative) ----------
  // 1) échauffement : 3 voies faciles déjà réussies à vue / flash, de la plus facile à la plus dure
  // 2) travail : 1 à 2 voies (projets « travail en cours », nouvelles voies de cotation équivalente ou un cran au-dessus)
  // 3) renforcement des acquis (détente, selon l'énergie) : voies réussies à vue / après travail, entre l'échauffement et le travail
  function training(topo, opts = {}) {
    const rnd = rng(opts.seed || 1);
    const my = topo.my || {}, tries = topo.tries || {};
    const voies = flat(topo).filter(v => gi(v.grade) >= 0).map(v => ({ ...v, g: gi(v.grade), r: rnd() }));
    const byG = (a, b) => a.g - b.g || a.r - b.r;
    const st = v => my[v.id];
    const weak = new Set(((opts.skills && opts.skills.weaknesses) || []).map(t => t.k));
    const labelOf = {}; (topo.tagDefs || []).forEach(c => c.tags.forEach(t => labelOf[t.k] = t.l));
    const doneV = voies.filter(v => DONE.includes(st(v)));
    const out = { warmup: [], work: [], reinforce: [], note: '' };
    const used = new Set();
    const take = (list, v, reason) => { used.add(v.id); list.push({ v, reason }); };
    const STAT = { avue: 'Réussie à vue', flash: 'Réussie en flash', apres: 'Réussie après travail' };

    if (!doneV.length) { // débutant : on propose simplement les voies les plus faciles du mur
      const easy = voies.filter(v => !st(v)).sort(byG);
      const pickEasy = []; const rels = new Set();
      for (const v of easy) { if (pickEasy.length >= 3) break; if (!rels.has(v.rel) || easy.length < 6) { pickEasy.push(v); rels.add(v.rel); } }
      pickEasy.forEach(v => take(out.warmup, v, 'Nouvelle voie facile pour commencer'));
      out.note = 'Pas encore de voie réussie enregistrée : voici les voies les plus faciles du mur pour démarrer. La séance s’affinera avec vos réussites.';
      return out;
    }

    // niveau « confortable » : 70e percentile des cotations déjà réussies
    const sortedG = doneV.map(v => v.g).sort((a, b) => a - b), limit = sortedG[Math.floor(0.7 * (sortedG.length - 1))];

    // 1) échauffement
    const pool = doneV.filter(v => st(v) === 'avue' || st(v) === 'flash').sort(byG);
    if (pool.length >= 3) {
      const n = Math.max(3, Math.ceil(pool.length * 0.35)), low = pool.slice(0, n);
      [low[0], low[Math.floor((n - 1) / 2)], low[n - 1]].forEach(v => take(out.warmup, v, STAT[st(v)]));
    } else { // pas assez de voies à vue / flash : on complète avec des voies réussies après travail, puis des voies nouvelles faciles
      pool.forEach(v => take(out.warmup, v, STAT[st(v)]));
      doneV.filter(v => st(v) === 'apres' && !used.has(v.id)).sort(byG).forEach(v => { if (out.warmup.length < 3) take(out.warmup, v, STAT[st(v)]); });
      voies.filter(v => !st(v) && !used.has(v.id)).sort(byG).forEach(v => { if (out.warmup.length < 3) take(out.warmup, v, 'Nouvelle voie facile'); });
    }
    out.warmup.sort((a, b) => byG(a.v, b.v));
    const warmTop = out.warmup.length ? Math.max(...out.warmup.map(x => x.v.g)) : -1;

    // 2) travail
    const projects = voies.filter(v => st(v) === 'travail' && !used.has(v.id)).sort((a, b) => (tries[b.id] || 0) - (tries[a.id] || 0) || byG(a, b));
    const refIdx = projects.length ? projects.map(v => v.g).sort((a, b) => a - b)[Math.floor((projects.length - 1) / 2)] : limit + 1;
    const near = (lo, hi) => voies.filter(v => !st(v) && !used.has(v.id) && v.g >= lo && v.g <= hi);
    let fresh = near(refIdx, refIdx + 2); if (fresh.length < 2) fresh = near(refIdx - 1, refIdx + 4); // trop peu de choix : on élargit un peu
    const matches = v => (v.tags || []).filter(t => weak.has(t));
    fresh.sort((a, b) => matches(b).length - matches(a).length || Math.abs(a.g - (refIdx + 1)) - Math.abs(b.g - (refIdx + 1)) || a.r - b.r);
    const freshReason = v => {
      const m = matches(v), why = m.length ? ` · pour travailler votre point faible : ${m.map(k => labelOf[k] || k).join(', ')}` : '';
      return (projects.length ? (v.g <= refIdx ? 'Nouvelle voie · cotation équivalente à vos voies de travail' : 'Nouvelle voie · légèrement plus dure que vos voies de travail') : 'Nouvelle voie · un cran au-dessus de votre niveau habituel') + why;
    };
    const projReason = v => `Voie de travail en cours${tries[v.id] ? ` · ${tries[v.id]} essai${tries[v.id] > 1 ? 's' : ''} noté${tries[v.id] > 1 ? 's' : ''}` : ''}`;
    if (projects.length && fresh.length) { take(out.work, projects[0], projReason(projects[0])); take(out.work, fresh[0], freshReason(fresh[0])); }
    else if (projects.length) projects.slice(0, 2).forEach(v => take(out.work, v, projReason(v)));
    else { const a = fresh[0], b = fresh.find(v => a && v.rel !== a.rel) || fresh[1]; [a, b].filter(Boolean).forEach(v => take(out.work, v, freshReason(v))); }
    out.work.sort((a, b) => byG(a.v, b.v));
    const workMin = out.work.length ? Math.min(...out.work.map(x => x.v.g)) : limit + 1;

    // 3) renforcement des acquis : entre l'échauffement et le travail
    const pick = (lo, hi, sts) => doneV.filter(v => !used.has(v.id) && sts.includes(st(v)) && v.g >= lo && v.g <= hi).sort(byG);
    let cand = pick(warmTop + 1, workMin - 1, ['avue', 'apres']);
    if (cand.length < 3) cand = pick(warmTop, workMin, ['avue', 'apres']);
    if (cand.length < 3) cand = pick(warmTop, workMin, ['avue', 'apres', 'flash']);
    if (cand.length) {
      const k = Math.min(3, cand.length), idx = k === 1 ? [Math.floor(cand.length / 2)] : Array.from({ length: k }, (_, i) => Math.round(i * (cand.length - 1) / (k - 1)));
      [...new Set(idx)].forEach(i => take(out.reinforce, cand[i], STAT[st(cand[i])]));
    } else out.note = 'Pas encore assez de voies réussies entre votre échauffement et vos voies de travail pour proposer du renforcement.';
    return out;
  }

  const api = { skills, training, hash };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Coach = api;
})(typeof self !== 'undefined' ? self : this);
