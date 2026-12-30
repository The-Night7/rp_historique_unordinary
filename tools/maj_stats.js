// Met à jour site/data/stats.json avec un nouvel export Discord, sans recalculer l'existant.
// Usage : node tools/maj_stats.js "chemin/export_partie1.zip" ["chemin/export_partie2.zip" ...]
//
// - Compare les messages des nouveaux zips à ceux de tous les zips déjà rangés dans historique_rp_zip/ :
//   seuls les messages absents des anciens exports sont ajoutés (salon + date + heure).
// - Met à jour : messages par personnage et par jour, lieux, scènes, partenaires, niveaux (pseudos),
//   points d'évolution (embeds du bot uru-chan), total et activité quotidienne.
// - Copie ensuite les zips dans historique_rp_zip/ (s'ils n'y sont pas déjà).
// Il faut la commande `unzip` (présente sur macOS et Linux).
const fs = require("fs"), path = require("path"), os = require("os");
const { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");
const ZIPDIR = path.join(root, "historique_rp_zip");
const STATS = path.join(root, "site", "data", "stats.json");

const BOTS = new Set(["uru-chan", "NXGen", "UnbelievaBoat", "DraftBot"]);
const NOT_CHAR = new Set(["Narrateur", "Informations", "Messagerie"]);
// catégorie Discord → ville (comparaison sans tenir compte des majuscules)
const TOWN = [["NEW BOSTIN", "New Bostin"], ["WELLSTON", "Wellston"], ["ROWDEN", "Rowden"], ["WESTVIEW", "Westview"], ["AGWIN", "Agwin"], ["AUTRES LIEUX", "Quartiers & zones"], ["Habitations", "Autres"]];
// pseudos Discord → nom du personnage dans les stats
const ALIAS = { "゙🌑 〢 Evi Masewood": "Evi Masewood", "Hécate Häyhä": "Hécate", "Wu Dao Sung": "Wu Dao", "Isaure Lazare": "Isaure", "Power Chisio": "Power", "Marc Marquez": "Marc", "Hizo": "Hizo Vertini", "Marie 1.0": "Marie", "Kaïra (Leonie)": "Leonie", "andrea": "Andrea", "Axel Brandt": "Axel", "axel": "Axel", "<@542045984297975857>": "Andrea" };

const HEAD = /^\[(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d:\d\d)\] (.+?) : ?(.*)$/;
const INVIS = /[\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2060\ufeff]/g;

function unzipTo(zip, dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("unzip", ["-oq", zip, "-d", dir], { stdio: ["ignore", "ignore", "inherit"] });
}
function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else if (e.name.endsWith(".txt")) yield p;
  }
}
// Lit les exports (dossiers décompressés) et renvoie les messages dédoublonnés, triés par date et heure.
function readExports(dirs) {
  const msgs = new Map();
  for (const d of dirs) for (const file of walk(d)) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const meta = {};
    for (const l of lines.slice(0, 8)) {
      if (l.startsWith("Salon :")) meta.salon = l.slice(8).trim().replace(/ \(\d+\)$/, "").replace(/^#+/, "");
      else if (l.startsWith("Catégorie :")) meta.cat = l.slice(11).trim();
    }
    let cur = null;
    for (const l of lines) {
      const m = HEAD.exec(l);
      if (m) {
        const [, dd, mm, yy, t, author, text] = m;
        cur = { date: `${yy}-${mm}-${dd}`, time: t, author, text, salon: meta.salon || path.basename(file, ".txt"), cat: meta.cat || "" };
        const key = [cur.salon, cur.date, t, author].join("\u0000");
        msgs.set(key, cur);
      } else if (cur && l.startsWith("    ")) cur.text += "\n" + l.slice(4);
    }
  }
  return [...msgs.values()].sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : a.date + a.time > b.date + b.time ? 1 : 0));
}

const lvl = a => { const m = /[\[{](\d+\.\d)[\]}]\s*$/.exec(a); return m ? m[1] : null; };
function name(author) {
  // « Nom | capacité | niveau » → Nom ; niveau entre crochets ou accolades retiré ; lettres stylisées normalisées
  let a = author.replace(INVIS, "").replace(/\s*\[BOT\]\s*$/, "").split(" | ")[0].replace(/\s*[\[{][^\]}]*[\]}]\s*$/, "");
  a = a.normalize("NFKC").trim();
  return ALIAS[a] || a;
}
const salon = s => s.replace(/^「[^」]*」/, "").trim();
const town = cat => { for (const [k, v] of TOWN) if (cat.toLowerCase().includes(k.toLowerCase())) return v; return "Autres"; };
const isBot = m => BOTS.has(name(m.author)) || m.author.endsWith("[BOT]");
const notChar = n => NOT_CHAR.has(n) || BOTS.has(n) || n.startsWith("Narrateur");
// compteur ordonné : l'ordre d'insertion départage les égalités, comme pour l'existant
const counter = pairs => new Map(pairs.map(([k, v]) => [k, v]));
const inc = (c, k, n = 1) => c.set(k, (c.get(k) || 0) + n);
const mostCommon = (c, cap) => [...c.entries()].map((e, i) => [e, i]).sort((x, y) => y[0][1] - x[0][1] || x[1] - y[1]).map(x => [x[0][0], x[0][1]]).slice(0, cap ?? Infinity);
const newChar = d => ({ msgs: 0, first: d, last: d, days: {}, places: [], partners: [], levels: [], pe: { total: 0, n: 0 }, scenes: [] });

function main() {
  const zips = process.argv.slice(2);
  if (!zips.length) { console.error('Usage : node tools/maj_stats.js "export_partie1.zip" ["export_partie2.zip" ...]'); process.exit(1); }
  for (const z of zips) if (!fs.existsSync(z)) { console.error("Introuvable : " + z); process.exit(1); }
  const base = new Set(zips.map(z => path.basename(z)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rp-maj-"));
  try {
    const olds = fs.readdirSync(ZIPDIR).filter(f => f.endsWith(".zip") && !base.has(f)).sort();
    olds.forEach((f, i) => unzipTo(path.join(ZIPDIR, f), path.join(tmp, "old", String(i))));
    zips.forEach((z, i) => unzipTo(z, path.join(tmp, "new", String(i))));
    const old = readExports([path.join(tmp, "old")]);
    const oldKeys = new Set(old.map(m => [m.salon, m.date, m.time].join("\u0000")));
    const fresh = readExports([path.join(tmp, "new")]).filter(m => !oldKeys.has([m.salon, m.date, m.time].join("\u0000")));
    const S = JSON.parse(fs.readFileSync(STATS, "utf8")), CH = S.chars;

    const seq = new Map(); // fil complet de chaque salon, pour la fenêtre des partenaires
    for (const m of [...old, ...fresh]) { if (!seq.has(m.salon)) seq.set(m.salon, []); seq.get(m.salon).push(m); }
    for (const l of seq.values()) l.sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : a.date + a.time > b.date + b.time ? 1 : 0));

    const daily = counter(S.daily);
    const places = new Map(S.places.map(p => [p.name + "\u0000" + p.town, p]));
    const plchars = new Map(S.places.map(p => [p.name + "\u0000" + p.town, counter(p.chars)]));
    const added = new Map();

    for (const m of fresh) {
      const n = name(m.author);
      if (isBot(m)) { // embeds « Points d'Évolution »
        const pe = /Points d'Évolution[\s\S]*?Type: \*\*(\w+)\*\*[\s\S]*?Points gagnés : \*\*(\d+)\*\*[\s\S]*?Personnage : (.+?)\s*$/.exec(m.text);
        if (pe) {
          const who = name(pe[3]), c = CH[who] || (CH[who] = newChar(m.date));
          c.pe.total = (c.pe.total || 0) + +pe[2]; c.pe[pe[1]] = (c.pe[pe[1]] || 0) + +pe[2]; c.pe.n = (c.pe.n || 0) + 1;
        }
        continue;
      }
      const d = m.date, sal = salon(m.salon), tw = town(m.cat), key = sal + "\u0000" + tw;
      inc(daily, d); S.total += 1;
      let p = places.get(key);
      if (!p) { p = { name: sal, town: tw, msgs: 0, first: d, last: d, chars: [] }; places.set(key, p); plchars.set(key, new Map()); }
      p.msgs += 1; if (d < p.first) p.first = d; if (d > p.last) p.last = d;
      if (notChar(n)) continue;
      inc(plchars.get(key), n);
      const c = CH[n] || (CH[n] = newChar(d));
      inc(added, n);
      c.msgs += 1; if (d < c.first) c.first = d; if (d > c.last) c.last = d;
      c.days[d] = (c.days[d] || 0) + 1;
      const pl = counter(c.places); inc(pl, sal); c.places = mostCommon(pl);
      const v = lvl(m.author);
      if (v && (!c.levels.length || c.levels[c.levels.length - 1][1] !== v)) c.levels.push([d, v]);
      // partenaires : personnages dans les 3 messages avant / après, même salon
      const l = seq.get(m.salon), i = l.indexOf(m);
      const win = new Set(l.slice(Math.max(0, i - 3), i + 4).map(x => name(x.author)).filter(w => w !== n && !notChar(w)));
      const pc = counter(c.partners); for (const w of win) inc(pc, w);
      c.partners = mostCommon(pc, Math.max(10, c.partners.length));
      // scènes : une par personnage, jour et salon
      let sc = c.scenes.find(s => s[0] === d && s[1] === sal && s[2] === tw);
      if (!sc) { sc = [d, sal, tw, 0, []]; c.scenes.push(sc); c.scenes.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); }
      sc[3] += 1;
    }

    // « avec » des scènes touchées : tous les personnages du même salon ce jour-là
    const present = new Map();
    for (const m of [...old, ...fresh]) {
      const n = name(m.author); if (notChar(n) || isBot(m)) continue;
      const k = m.date + "\u0000" + salon(m.salon); if (!present.has(k)) present.set(k, new Set()); present.get(k).add(n);
    }
    const touched = new Set(fresh.map(m => m.date + "\u0000" + salon(m.salon)));
    for (const [n, c] of Object.entries(CH)) for (const s of c.scenes) {
      const k = s[0] + "\u0000" + s[1]; if (!touched.has(k)) continue;
      const prev = s[4], rank = x => prev.includes(x) ? [0, prev.indexOf(x)] : [1, 0];
      s[4] = [...(present.get(k) || [])].filter(x => x !== n).sort((a, b) => { const ra = rank(a), rb = rank(b); return ra[0] - rb[0] || ra[1] - rb[1] || (a < b ? -1 : a > b ? 1 : 0); });
    }

    for (const [k, p] of places) p.chars = mostCommon(plchars.get(k), 6);
    S.places = [...places.values()].map((p, i) => [p, i]).sort((a, b) => b[0].msgs - a[0].msgs || a[1] - b[1]).map(x => x[0]);
    S.daily = [...daily.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    fs.writeFileSync(STATS, JSON.stringify(S));

    for (const z of zips) { const dst = path.join(ZIPDIR, path.basename(z)); if (!fs.existsSync(dst)) fs.copyFileSync(z, dst); }
    const by = mostCommon(added).map(([k, v]) => `${k} ${v}`).join(", ");
    console.log(`${fresh.length} nouveaux messages (${fresh.length ? fresh[0].date + " → " + fresh[fresh.length - 1].date : "aucun"}).`);
    if (by) console.log("Par personnage : " + by);
    console.log("stats.json mis à jour. Ensuite : node tools/valider.js, puis node tools/export_md.js.");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
main();
