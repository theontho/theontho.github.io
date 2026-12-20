"use strict";

const FILTERS = ["visibility", "kind", "status", "tech", "has", "publish"];
const CHIP_LABELS = {
  major: "Major",
  minor: "Tools",
  side: "Side",
  tooling: "Tooling",
  contrib: "Contributions",
  archive: "Archive",
};
const EXCEPTIONAL_STATUSES = {
  early: "Alpha",
  beta: "Rough edges",
  merged: "Merged",
  superseded: "Superseded",
};
const SELF_EXPLANATORY_CATEGORIES = new Set(["major", "contrib", "archive"]);
const PROJECT_ALIASES = { "gui-shootout-2026-11": "desktop-ui-eval" };

const state = {
  category: "all", query: "", view: "projects", project: null,
  visibility: "all", kind: "all", status: "all", tech: "all", has: "all", publish: "all",
};
let data, stats, categoryById, galleryList = [], lightboxIndex = 0, filtersOpen = false;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "style") el.style.cssText = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function timeAgo(iso) {
  if (!iso) return "";
  const days = Math.floor((Date.now() - new Date(iso)) / 86400000);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30.4);
  if (months < 12) return `${months} month${months > 1 ? "s" : ""} ago`;
  const years = Math.floor(days / 365);
  return `${years} year${years > 1 ? "s" : ""} ago`;
}

const repoUrl = (p) => (p.repo ? `https://github.com/${p.repo}` : null);
const statsFor = (p) => (p.noStats ? {} : (stats.projects || {})[p.id] || {});
const isDefaultAllView = () =>
  state.view === "projects" && state.category === "all" && !state.query && FILTERS.every((k) => state[k] === "all");

const KINDS = {
  mine: { label: "My projects", test: (p) => p.role === "author" },
  contrib: { label: "Contributions", test: (p) => p.role === "contributor" },
  replaced: { label: "Replaced by a newer project", test: (p) => !!(p.superseded_by || p.superseded_note) },
  current: { label: "Not replaced", test: (p) => !(p.superseded_by || p.superseded_note) },
};
const HAS = {
  screenshots: { label: "Has screenshots", test: (p) => (p.screenshots || []).length > 0 },
  release: { label: "Has releases", test: (p) => !!statsFor(p).release && p.role !== "contributor" },
  prs: { label: "Has my pull requests", test: (p) => (statsFor(p).pull_requests || []).length > 0 },
  live: { label: "Has a live site or download", test: (p) => (p.links || []).some((l) => /play|use it|live|docs site|desktop app|npm|sheprd\.org|website|report/i.test(l.label)) },
};

function passesFilters(p, skip) {
  if (skip !== "category" && state.category !== "all" && p.category !== state.category) return false;
  if (state.visibility !== "all" && (state.visibility === "private") !== !!p.private) return false;
  if (state.kind !== "all" && !KINDS[state.kind]?.test(p)) return false;
  if (state.status !== "all" && p.status !== state.status) return false;
  if (state.tech !== "all" && !(p.tech || []).includes(state.tech)) return false;
  if (state.has !== "all" && !HAS[state.has]?.test(p)) return false;
  if (state.publish !== "all" && p.publish?.recommendation !== state.publish) return false;
  return true;
}

function matches(p, skip) {
  if (!passesFilters(p, skip)) return false;
  if (!state.query) return true;
  const hay = [
    p.name, p.summary, p.progress, p.repo, p.private ? "private" : "public",
    p.publish?.recommendation, ...(p.tech || []), ...(p.highlights || []),
  ].join(" ").toLowerCase();
  return state.query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

const whenBadge = (p) => (p.when ? h("span", { class: "when-badge", title: "When this was done" }, p.when) : null);

function statusBadge(p) {
  const s = data.statuses[p.status] || { label: p.status };
  return h("span", { class: `status status-${p.status}`, title: s.description || "" }, s.label);
}

function cardStatusNote(p) {
  const label = EXCEPTIONAL_STATUSES[p.status];
  if (!label) return null;
  const desc = data.statuses[p.status]?.description || "";
  return h("span", { class: `card-status status-${p.status}`, title: desc }, label);
}

function cardFootText(p) {
  const s = statsFor(p);
  const parts = [];
  const primaryTech = (p.tech || []).slice(0, 2).join(" · ");
  if (primaryTech) parts.push(primaryTech);
  if (p.role === "contributor" && s.merged_prs) {
    parts.push(`${s.merged_prs} merged PR${s.merged_prs > 1 ? "s" : ""}`);
  } else if (s.release && p.role !== "contributor" && /^v?\d/.test(s.release.tag)) {
    parts.push(s.release.tag);
  } else if (s.pushed_at) {
    parts.push(`updated ${timeAgo(s.pushed_at)}`);
  }
  return parts.join(" · ");
}

const byId = (id) => data.projects.find((x) => x.id === id);

function replacedLine(p) {
  const next = p.superseded_by && byId(p.superseded_by);
  if (!next && !p.superseded_note) return null;
  return h("p", { class: "replaced" }, "↳ ",
    next ? ["Replaced by ", h("a", { href: `?project=${next.id}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); openProject(next.id); } }, next.name), next.private ? " (private)" : ""]
      : p.superseded_note);
}

function earlierVersions(p) {
  const older = data.projects.filter((x) => x.superseded_by === p.id);
  if (!older.length) return null;
  return h("div", { class: "earlier" }, h("h3", {}, "Earlier versions"),
    h("ul", {}, older.map((o) => h("li", {},
      h("a", { href: `?project=${o.id}`, onclick: (e) => { e.preventDefault(); openProject(o.id); } }, o.name),
      o.private ? " (private)" : "", `: ${o.summary}`))));
}

function card(p, className = "card") {
  const shot = (p.screenshots || [])[0];
  const note = cardStatusNote(p);
  const kickerItems = [
    note,
    p.when ? h("span", { class: "card-when" }, p.when) : null,
    p.private ? h("span", { class: "private-badge" }, "Private") : null,
  ].filter(Boolean);
  const foot = cardFootText(p);
  return h("article", {
    class: className, tabindex: "0", role: "button", "aria-label": `${p.name}: details`,
    onclick: () => openProject(p.id),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openProject(p.id); } },
  },
  shot ? h("div", { class: "thumb" }, h("img", { src: shot.src, alt: shot.caption, loading: "lazy" })) : null,
  h("div", { class: "card-body" },
    kickerItems.length ? h("div", { class: "card-kicker" }, kickerItems) : null,
    h("h3", {}, p.name),
    h("p", { class: "summary" }, p.summary),
    replacedLine(p),
    foot ? h("p", { class: "card-foot" }, foot) : null));
}

function compactRow(p) {
  const note = cardStatusNote(p);
  const meta = [
    note,
    p.when ? h("span", { class: "card-when" }, p.when) : null,
    p.private ? h("span", { class: "private-badge" }, "Private") : null,
  ].filter(Boolean);
  const foot = cardFootText(p);
  return h("li", { class: "compact-item" },
    h("button", {
      type: "button", class: "compact-row",
      onclick: () => openProject(p.id),
    },
    h("span", { class: "compact-main" },
      h("span", { class: "compact-head" },
        h("strong", {}, p.name),
        meta.length ? h("span", { class: "compact-notes" }, meta) : null),
      h("span", { class: "compact-summary" }, p.summary)),
    foot ? h("span", { class: "compact-foot" }, foot) : null));
}

function renderProfile() {
  const prof = data.profile;
  document.getElementById("name").textContent = prof.name;
  document.getElementById("tagline").textContent = prof.tagline;
  document.getElementById("profile-links").replaceChildren(
    ...prof.links.map((l) => h("li", {}, h("a", { href: l.url, rel: "me" }, l.label))));
  const own = data.projects.filter((p) => p.role === "author");
  const contrib = data.projects.length - own.length;
  const merged = data.projects.reduce((n, p) => n + (statsFor(p).merged_prs || 0), 0);
  const releases = own.filter((p) => statsFor(p).release).length;
  const parts = [
    `${own.length} own projects`,
    `${contrib} contributions`,
    merged ? `${merged} merged upstream PRs` : null,
    releases ? `${releases} with releases` : null,
  ].filter(Boolean);
  document.getElementById("totals").textContent = parts.join(" · ");
  if (prof.local) {
    document.body.classList.add("local-copy");
    const banner = document.getElementById("local-banner");
    banner.hidden = false;
    banner.textContent = "Local copy · includes private projects · do not publish";
    document.title = `${document.title} (local)`;
  }
  if (stats.generated_at) {
    document.getElementById("generated").textContent = ` (last refresh ${new Date(stats.generated_at).toLocaleDateString()})`;
  }
}

function syncFilterDrawer() {
  const activeCount = FILTERS.filter((k) => state[k] !== "all").length;
  const btn = document.getElementById("filter-toggle");
  const panel = document.getElementById("filters-panel");
  panel.hidden = !filtersOpen;
  btn.setAttribute("aria-expanded", String(filtersOpen));
  btn.classList.toggle("active", filtersOpen || activeCount > 0);
  btn.replaceChildren(...["Filters", activeCount ? h("span", { class: "count" }, activeCount) : null].filter(Boolean));
}

function renderChips() {
  const counts = Object.fromEntries(data.categories.map((c) => [c.id, 0]));
  const visible = data.projects.filter((p) => matches(p, "category"));
  visible.forEach((p) => counts[p.category]++);
  const chip = (id, label, count) => h("button", {
    type: "button", class: "chip", "aria-pressed": String(state.category === id),
    onclick: () => { state.category = id; update(); },
  }, label, h("span", { class: "count" }, count));
  document.getElementById("chips").replaceChildren(
    chip("all", "All", visible.length),
    ...data.categories
      .filter((c) => counts[c.id] || state.category === c.id)
      .map((c) => chip(c.id, CHIP_LABELS[c.id] || c.title, counts[c.id])));
  renderFilters();
  document.querySelectorAll(".view-toggle button").forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
}

function renderFilters() {
  const count = (fn) => data.projects.filter(fn).length;
  const select = (key, label, options) => {
    const opts = options.filter(([, , n]) => n > 0 || state[key] !== "all");
    if (opts.length < 2 && state[key] === "all") return null;
    return h("label", { class: "filter" + (state[key] !== "all" ? " active" : "") },
      h("span", {}, label),
      h("select", { onchange: (e) => { state[key] = e.target.value; update(); } },
        h("option", { value: "all" }, "Any"),
        opts.map(([value, text, n]) => h("option", { value, selected: state[key] === value }, `${text} (${n})`))));
  };
  const techCounts = {};
  data.projects.forEach((p) => (p.tech || []).forEach((t) => { techCounts[t] = (techCounts[t] || 0) + 1; }));
  const techs = Object.entries(techCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const recs = [...new Set(data.projects.map((p) => p.publish?.recommendation).filter(Boolean))];
  const controls = [
    select("visibility", "Visibility", [
      ["public", "Public", count((p) => !p.private)], ["private", "Private", count((p) => p.private)]]),
    select("kind", "Type", Object.entries(KINDS).map(([k, v]) => [k, v.label, count(v.test)])),
    select("status", "Status", Object.entries(data.statuses).map(([k, v]) => [k, v.label, count((p) => p.status === k)])),
    select("tech", "Tech", techs.map(([t, n]) => [t, t, n])),
    select("has", "Has", Object.entries(HAS).map(([k, v]) => [k, v.label, count(v.test)])),
    recs.length ? select("publish", "Going public", recs.map((r) => [r, r, count((p) => p.publish?.recommendation === r)])) : null,
  ].filter(Boolean);
  const active = FILTERS.some((k) => state[k] !== "all") || state.category !== "all" || state.query;
  document.getElementById("filters").replaceChildren(...controls, ...[
    active ? h("button", {
      type: "button", class: "clear", onclick: () => {
        FILTERS.forEach((k) => { state[k] = "all"; });
        state.category = "all"; state.query = ""; document.getElementById("search").value = ""; update();
      },
    }, "Reset all") : null].filter(Boolean));
  syncFilterDrawer();
}

function renderFeatured() {
  const el = document.getElementById("featured");
  const show = isDefaultAllView();
  el.hidden = !show;
  if (!show) return;
  const featured = data.projects.filter((p) => p.featured);
  el.replaceChildren(
    h("div", { class: "section-head" }, h("h2", {}, "Featured")),
    h("div", { class: "featured-grid" }, featured.map((p) => card(p, "card feature-card"))));
}

function renderCategoryItems(items) {
  const withShots = items.filter((p) => (p.screenshots || []).length > 0);
  const textOnly = items.filter((p) => !(p.screenshots || []).length);
  return [
    withShots.length ? h("div", { class: "grid" }, withShots.map((p) => card(p))) : null,
    textOnly.length ? h("ul", { class: "compact-list" }, textOnly.map(compactRow)) : null,
  ].filter(Boolean);
}

function renderProjects() {
  const root = document.getElementById("projects");
  root.hidden = state.view !== "projects";
  const defaultAll = isDefaultAllView();
  const sections = data.categories.map((c) => {
    const items = data.projects.filter((p) =>
      p.category === c.id && !(defaultAll && p.featured) && matches(p));
    if (!items.length) return null;
    if (c.id === "archive" && defaultAll) {
      return h("section", { class: "category category-archive", id: `cat-${c.id}` },
        h("details", { class: "archive-disclosure" },
          h("summary", {}, `Archive · ${items.length} older or superseded project${items.length === 1 ? "" : "s"}`),
          ...renderCategoryItems(items)));
    }
    const title = (c.id === "major" && defaultAll) ? "More major projects" : c.title;
    const showBlurb = c.blurb && !SELF_EXPLANATORY_CATEGORIES.has(c.id);
    return h("section", { class: "category", id: `cat-${c.id}` },
      h("h2", {}, title),
      showBlurb ? h("p", { class: "section-blurb" }, c.blurb) : null,
      ...renderCategoryItems(items));
  }).filter(Boolean);
  root.replaceChildren(...sections);
  return sections.length;
}

function renderGallery() {
  const section = document.getElementById("gallery");
  section.hidden = state.view !== "gallery";
  galleryList = data.projects.filter(matches).flatMap((p) =>
    (p.screenshots || []).map((s) => ({ ...s, project: p })));
  document.getElementById("gallery-grid").replaceChildren(...galleryList.map((s, i) =>
    h("figure", { class: "shot", onclick: () => openLightbox(galleryList, i) },
      h("img", { src: s.src, alt: s.caption, loading: "lazy" }),
      h("figcaption", {}, h("b", {}, s.project.name), " · ", s.caption))));
  return galleryList.length;
}

function syncUrl() {
  const params = new URLSearchParams();
  if (state.category !== "all") params.set("category", state.category);
  if (state.view !== "projects") params.set("view", state.view);
  if (state.query) params.set("q", state.query);
  FILTERS.forEach((k) => { if (state[k] !== "all") params.set(k, state[k]); });
  if (state.project) params.set("project", state.project);
  const qs = params.toString();
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}

function update() {
  renderChips();
  renderFeatured();
  const n = state.view === "projects" ? renderProjects() : renderGallery();
  if (state.view === "projects") document.getElementById("gallery").hidden = true;
  else document.getElementById("projects").hidden = true;
  document.getElementById("empty").hidden = n > 0;
  syncUrl();
}

function openProject(id) {
  id = PROJECT_ALIASES[id] || id;
  const p = data.projects.find((x) => x.id === id);
  if (!p) return;
  state.project = id;
  syncUrl();
  const s = statsFor(p);
  const dialog = document.getElementById("project-dialog");
  const statItems = [
    p.role === "contributor" && s.merged_prs ? ["Merged PRs", s.merged_prs] : null,
    s.stars != null ? [p.role === "contributor" ? "Upstream stars" : "Stars", s.stars.toLocaleString()] : null,
    s.language ? ["Language", s.language] : null,
    s.release && p.role !== "contributor" ? ["Latest release", `${s.release.tag} · ${timeAgo(s.release.published_at)}`] : null,
    s.commits ? ["Commits", s.commits.toLocaleString()] : null,
    s.pushed_at ? ["Last update", timeAgo(s.pushed_at)] : null,
    s.created_at && p.role !== "contributor" ? ["Started", new Date(s.created_at).toLocaleDateString(undefined, { year: "numeric", month: "short" })] : null,
  ].filter(Boolean);
  const links = [
    repoUrl(p) ? { label: p.role === "contributor" ? "Upstream repo" : "GitHub repo", url: repoUrl(p) } : null,
    p.fork ? { label: "My fork", url: `https://github.com/${p.fork}` } : null,
    ...(p.links || []),
    // p/<id>/ carries the project's own social card, which /?project=<id> can't.
    p.private ? null : { label: "Share link", url: `p/${p.id}/` },
  ].filter(Boolean).filter((l, i, arr) => arr.findIndex((x) => x.url === l.url) === i);
  const shots = (p.screenshots || []).map((x) => ({ ...x, project: p }));
  document.getElementById("dialog-body").replaceChildren(...[
    h("div", { class: "dialog-head" },
      h("div", {},
        h("div", { class: "dialog-meta" },
          h("span", { class: "category-label" }, categoryById[p.category].title),
          statusBadge(p),
          whenBadge(p),
          p.private ? h("span", { class: "private-badge" }, "Private") : null),
        h("h2", { id: "dialog-title" }, p.name)),
      h("button", { type: "button", class: "close", "aria-label": "Close", onclick: () => dialog.close() }, "×")),
    h("p", { class: "dialog-summary" }, p.summary),
    links.length ? h("ul", { class: "link-list dialog-links" }, links.map((l) =>
      h("li", {}, h("a", { href: l.url, class: l.primary ? "primary" : null }, l.label)))) : null,
    p.progress ? h("p", { class: "progress" }, h("strong", {}, "Status: "), p.progress) : null,
    replacedLine(p),
    statItems.length ? h("div", { class: "stat-row" }, statItems.map(([k, v]) => h("div", { class: "stat" }, k, h("b", {}, v)))) : null,
    h("div", { class: "dialog-cols" },
      h("div", {}, h("h3", {}, "Highlights"), h("ul", {}, (p.highlights || []).map((x) => h("li", {}, x)))),
      h("div", {},
        h("h3", {}, "Built with"),
        h("p", { class: "tech-line" }, (p.tech || []).join(" · ")))),
    shots.length ? h("div", { class: "dialog-shots" }, shots.map((x, i) =>
      h("button", { type: "button", onclick: () => openLightbox(shots, i) },
        h("img", { src: x.src, alt: x.caption, loading: "lazy" }), h("span", {}, x.caption)))) : null,
    prList(p, s),
    earlierVersions(p),
    p.publish ? h("div", { class: "publish" },
      h("h3", {}, "Going public"),
      h("p", {}, h("strong", {}, p.publish.recommendation), p.publish.effort ? ` · effort ${p.publish.effort}` : "", p.publish.notes ? `. ${p.publish.notes}` : "")) : null,
  ].filter(Boolean));
  if (!dialog.open) dialog.showModal();
}

function prList(p, s) {
  const prs = s.pull_requests || [];
  if (!prs.length) return null;
  const date = (iso) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return h("div", { class: "prs" },
    h("details", { class: "prs-disclosure", open: prs.length <= 3 ? true : undefined },
      h("summary", {}, `My pull requests (${prs.length})`),
      h("ul", {}, prs.map((pr) => h("li", {},
        h("span", { class: `pr-state pr-${pr.state}` }, pr.state),
        h("a", { href: pr.url }, pr.title),
        h("span", { class: "pr-date" }, ` #${pr.number} · ${date(pr.merged_at || pr.created_at)}`))))));
}

function openLightbox(list, index) {
  galleryList = list;
  lightboxIndex = index;
  showLightbox();
  const lb = document.getElementById("lightbox");
  if (!lb.open) lb.showModal();
}

function showLightbox() {
  const s = galleryList[lightboxIndex];
  const img = document.getElementById("lightbox-img");
  img.src = s.src;
  img.alt = s.caption;
  document.getElementById("lightbox-caption").replaceChildren(
    h("span", {}, `${s.project.name}: ${s.caption}`),
    h("small", {}, `${s.source || ""} · ${lightboxIndex + 1} of ${galleryList.length}`));
}

function stepLightbox(delta) {
  lightboxIndex = (lightboxIndex + delta + galleryList.length) % galleryList.length;
  showLightbox();
}

function wire() {
  const search = document.getElementById("search");
  search.value = state.query;
  search.addEventListener("input", () => { state.query = search.value.trim(); update(); });
  document.getElementById("filter-toggle").addEventListener("click", () => {
    filtersOpen = !filtersOpen;
    syncFilterDrawer();
  });
  document.querySelectorAll(".view-toggle button").forEach((b) =>
    b.addEventListener("click", () => { state.view = b.dataset.view; update(); }));
  const dialog = document.getElementById("project-dialog");
  dialog.addEventListener("close", () => { state.project = null; syncUrl(); });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  const lb = document.getElementById("lightbox");
  lb.querySelector(".lb-prev").addEventListener("click", () => stepLightbox(-1));
  lb.querySelector(".lb-next").addEventListener("click", () => stepLightbox(1));
  lb.querySelector(".lb-close").addEventListener("click", () => lb.close());
  lb.addEventListener("click", (e) => { if (e.target === lb || e.target.tagName === "FIGURE") lb.close(); });
  lb.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") stepLightbox(-1);
    if (e.key === "ArrowRight") stepLightbox(1);
  });
}

async function main() {
  const [projects, statsJson] = await Promise.all([
    fetch("data/projects.json").then((r) => r.json()),
    fetch("data/stats.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  data = projects;
  stats = statsJson;
  categoryById = Object.fromEntries(data.categories.map((c) => [c.id, c]));
  const params = new URLSearchParams(location.search);
  if (categoryById[params.get("category")]) state.category = params.get("category");
  if (params.get("view") === "gallery") state.view = "gallery";
  state.query = params.get("q") || "";
  FILTERS.forEach((k) => { if (params.get(k)) state[k] = params.get(k); });
  if (FILTERS.some((k) => state[k] !== "all")) filtersOpen = true;
  renderProfile();
  wire();
  update();
  if (params.get("project")) openProject(params.get("project"));
}

main().catch((err) => {
  document.getElementById("projects").replaceChildren(
    h("p", { class: "empty" }, "Could not load the project list. ", String(err)));
});
