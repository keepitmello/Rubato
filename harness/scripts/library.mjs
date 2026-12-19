#!/usr/bin/env node
// No workspace, model, credentials, or live services in this lookup.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const list = value => Array.isArray(value) && value.every(x => typeof x === "string" && x.trim());

// The catalog, not the directory tree, selects the material shipped in the app.
export function readArticles(repo = root, { preview = false } = {}) {
  const base = join(repo, "docs/library");
  const articles = [];
  const ids = new Set();
  for (const group of readdirSync(base, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    const dir = join(base, group.name);
    const files = new Set(readdirSync(dir).filter(name => name.endsWith(".md")));
    if (preview && !existsSync(join(dir, "catalog.json"))) continue;
    for (const { id, aliases, sources, controls = [], cases } of readJson(join(dir, "catalog.json"))) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || ids.has(id) || !files.delete(`${id}.md`)) {
        throw new Error(`Invalid, duplicate or missing library article: ${group.name}/${id}`);
      }
      ids.add(id);
      const path = `docs/library/${group.name}/${id}.md`;
      const text = readFileSync(join(repo, path), "utf8").trim();
      const title = /^# (.+)/.exec(text)?.[1];
      if (!title || text.length > 6000 || !list(aliases) || !list(cases) || !list(controls) ||
          !list(sources) || !sources.length || [aliases, cases].some(rows =>
            !rows.some(x => /[가-힣]/.test(x)) || !rows.some(x => /[a-z]/i.test(x) && !/[가-힣]/.test(x)))) {
        throw new Error(`Check title, length, sources, controls and bilingual aliases/cases in ${path}`);
      }
      for (const source of sources) {
        const [file] = source.split("#");
        if (!/^[\w.-]+(?:\/[\w.@+()[\] -]+)*$/.test(file) || file.split("/").includes("..") ||
            !statSync(join(repo, file), { throwIfNoEntry: false })?.isFile()) {
          throw new Error(`${id}: missing source ${source}`);
        }
      }
      articles.push({ id, path, title, text, sources, controls, aliases, cases });
    }
    if (!preview && files.size) throw new Error(`Unlisted articles: ${[...files].join(", ")}`);
  }
  if (!articles.length) throw new Error("Empty Rubato library.");
  return articles;
}

export function buildLibrary(repo, { version, commit }) {
  const articles = readArticles(repo).map(({ cases, ...article }) => article);
  return { version, commit, articles };
}

function loadLibrary() {
  if (!existsSync(join(root, "bundle.json"))) {
    return buildLibrary(root, { version: readJson(join(root, "package.json")).version, commit: "development" });
  }
  const { version, commit } = readJson(join(root, "bundle.json"));
  const library = readJson(join(root, "library.json"));
  if (!version || !commit || version !== library.version || commit !== library.commit || !library.articles.length) {
    throw new Error("Rubato library version mismatch.");
  }
  return library;
}

const stop = new Set(("a an and are as at be by can did do does for from get had has have how i if in into is it its " +
  "me my of on or rubato that the their this to use was what when where which who why will with would you your " +
  "about should tell could need just now there some than then up so one each other really those t s re don isn doesn " +
  "루바토 루바토에서 어떻게 뭐야 해줘 있어 있어요 알려줘 왜 안 뭘 내 한 때 나 내가 이 무슨 말 가 좀 잘 못 뒤 중 와").split(" "));
function terms(value) {
  return (value.normalize("NFKC").toLowerCase().match(/[a-z0-9]+|[가-힣]+/g) ?? [])
    .filter(x => !stop.has(x))
    .map(x => x.length > 4 ? x.replace(/ies$/, "y").replace(/(?<!s)s$/, "").replace(/^([a-z]{4,})(ed|ing)$/, "$1") : x);
}

// Authors supply short phrases in both languages. Keep full Korean stems when
// a particle or ending follows them, and reward specific phrases over one word.
export function createSearch({ version, commit, articles }) {
  const frequency = new Map();
  const rows = articles.map(({ aliases, cases, ...article }) => {
    const keywords = new Set(terms(article.title));
    const names = new Set(), phrases = [], compounds = [], literal = [];
    for (const alias of aliases) {
      const words = alias === "Rubato" ? ["rubato"] : terms(alias);
      for (const word of words) keywords.add(word);
      if (words.length > 1) phrases.push(words);
      else if (words.length === 1 && !/\s/.test(alias)) names.add(words[0]);
      // Keep “use cases” and “What can Rubato do?” intact when most or all
      // words would otherwise disappear. A single surviving fragment is weak.
      else if (alias.includes(" ") && /^[a-z0-9 ]+$/i.test(alias)) {
        literal.push({ text: ` ${alias.toLowerCase()} `, words: alias.toLowerCase().split(" ") });
      }
      if (/^[가-힣 ]+$/.test(alias) && alias.includes(" ")) compounds.push(alias.replaceAll(" ", ""));
    }
    for (const key of keywords) frequency.set(key, (frequency.get(key) ?? 0) + 1);
    return { article, keywords, phrases, names, compounds, literal, body: new Set(terms(article.text)) };
  });
  const weight = key => 1 + Math.log((rows.length + 1) / (frequency.get(key) + 1));
  return question => {
    if (typeof question !== "string" || !question.trim() || question.length > 8000) {
      throw new Error("Supply one Rubato question.");
    }
    // Keep the subject of a general use question out of the search terms,
    // but retain any topic after the product, such as “for dictation”.
    const topic = question.trim().replace(/\s+/g, " ").replace(
      /^(?:why|what|how) (?:do|does|can|could|would|should|might) (?:i|you|we|they|people|anyone|someone|users|teams|a team) use (?:rubato|this app)\b/i,
      "Rubato",
    );
    const query = new Set(terms(topic));
    // A bare product question is about Rubato, not every job called “work”.
    if (/\brubato\b|루바토/i.test(topic) && [...query].every(word => /^(work|루바토[가는]?|돌아가)$/.test(word))) {
      query.clear();
      query.add("rubato");
    }
    const korean = [...query].filter(x => /[가-힣]/.test(x));
    const joined = question.replace(/\s+/g, "");
    const english = ` ${question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
    const matches = key => query.has(key) || (/[가-힣]/.test(key) && korean.some(word => word.startsWith(key)));
    const lone = query.size === 1 ? [...query][0] : null;
    const scored = [], isolated = [];
    for (const { article, keywords, phrases, names, compounds, literal, body } of rows) {
      let score = 0, hits = 0, direct = false;
      for (const key of keywords) if (matches(key)) {
        direct ||= names.has(key);
        hits++;
        score += weight(key) * (names.has(key) ? 1.5 : 1);
      }
      let overlap = 0;
      for (const key of query) if (body.has(key) && !keywords.has(key)) overlap++;
      let phrase = korean.length && compounds.some(text => joined.includes(text)) ? 2 : 0;
      for (const words of phrases) if (words.length > phrase && words.every(matches)) phrase = words.length;
      for (const entry of literal) {
        if (english.includes(entry.text) || (lone === "rubato" && entry.words.every(word => english.includes(` ${word} `)))) {
          phrase = Math.max(phrase, entry.words.length);
        }
      }
      // A single fragment like “app” in “app update” cannot identify the
      // topic of a question. Retain exact one-word lookups as a last resort.
      if (!direct && !phrase && hits < 2 && overlap < 4) {
        if (lone && keywords.has(lone)) isolated.push({ article, score });
        continue;
      }
      scored.push({ article, score: score + 2 * phrase + 0.5 * Math.min(6, overlap) });
    }
    if (!scored.length) scored.push(...isolated);
    scored.sort((a, b) => b.score - a.score || a.article.id.localeCompare(b.article.id));
    const results = scored.filter(row => row.score >= scored[0].score * 0.25).slice(0, 3).map(row => row.article);
    return { version, commit, results, guidance: results.length
      ? "Use only passages that address the question. Answer in the user's language. For live state, use rubato_control show with a listed domain or doctor."
      : "No matching article. Try a feature name or a synonym. Missing documentation does not establish lack of support." };
  };
}

let lookup;
export function searchLibrary(question) {
  lookup ??= createSearch(loadLibrary());
  return lookup(question);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "search") {
    const search = existsSync(join(root, "bundle.json")) ? searchLibrary
      : createSearch({ articles: readArticles(root, { preview: true }), version: "preview" });
    console.log(JSON.stringify(search(process.argv.slice(3).join(" ")), null, 2));
  } else if (process.argv[2] === "check") {
    const { catalog } = await import("./control/index.mjs");
    const domains = Object.keys(catalog());
    const articles = readArticles();
    const used = new Set(articles.flatMap(article => article.controls));
    const unknown = [...used].filter(key => !domains.includes(key));
    const uncovered = domains.filter(key => !used.has(key));
    const search = createSearch({ articles });
    const misses = [];
    let total = 0, first = 0;
    for (const { cases, id } of articles) for (const question of cases) {
      const ids = search(question).results.map(row => row.id);
      total++;
      if (ids[0] === id) first++;
      if (!ids.includes(id)) misses.push({ id, question, ids });
    }
    console.log(JSON.stringify({ articles: articles.length, total, first, misses, unknown, uncovered }, null, 2));
    if (misses.length || unknown.length || uncovered.length) process.exitCode = 1;
  } else {
    console.error("Usage: node harness/scripts/library.mjs search <question> | check");
    process.exitCode = 2;
  }
}
