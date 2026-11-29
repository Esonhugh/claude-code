// GitHub Project: when the session's folder is a GitHub repository, list its recent
// issues and pull requests in a pane. Reads only, through the local `gh` CLI.

const PANE = "github-project";
const LIMIT = 12;
const REMOTE = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100}?)(?:\.git)?\/?$/i;
const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_PAGER: "cat", NO_COLOR: "1" };

// What the pane shows: undefined until the first read finishes.
let view;

export function register(on) {
  on("session.start", async ($, e, next) => {
    const result = await next(e);
    // Open before returning: a pane opened after session.start is not committed with the module.
    const target = await detect($);
    if (target) void load($, target);
    return result;
  });

  on("ui.render", { component: "Pane", requestId: PANE }, ($, e, next) => {
    if (!view) return next(e);
    const { Box, Text, Link, Button } = $.ui.resolve(e);
    return pane({ Box, Text, Link, Button }, view, () => void refresh($));
  });
}

export function repositoryOf(remote) {
  const match = REMOTE.exec(String(remote ?? "").trim());
  if (!match || match[2] === "." || match[2] === "..") return undefined;
  return `${match[1]}/${match[2]}`;
}

async function refresh($) {
  const target = await detect($);
  if (target) await load($, target);
}

async function detect($) {
  const cwd = await $.session.cwd();
  // The configured URL: `git remote get-url` applies url.<base>.insteadOf and may hide github.com.
  const origin = await $.process.run(["git", "config", "--get", "remote.origin.url"], { cwd }).catch(() => undefined);
  const repo = origin?.exitCode === 0 ? repositoryOf(origin.stdout) : undefined;
  if (!repo) return undefined; // not a GitHub project: no pane
  view = { repo, loading: true };
  await $.ui.open({ id: PANE, title: "GitHub" });
  return { cwd, repo };
}

async function load($, { cwd, repo }) {
  $.ui.invalidate("ui.render");
  view = { repo, ...(await read($, cwd, repo)) };
  $.ui.invalidate("ui.render");
}

async function read($, cwd, repo) {
  const gh = (kind, fields) =>
    $.process.run(["gh", kind, "list", "--repo", repo, "--state", "all", "--limit", String(LIMIT), "--json", fields], {
      cwd,
      env: GH_ENV,
      timeoutMs: 10_000,
    }).catch(() => undefined);
  const [issues, pulls] = await Promise.all([gh("issue", "number,title,state,url"), gh("pr", "number,title,state,url,isDraft")]);
  if (pulls === undefined) return { error: "gh is not installed or did not answer." };
  if (pulls.exitCode !== 0) return { error: "gh could not read this repository. Run `gh auth status` to check the login." };
  // A repository with Issues turned off fails the issue query; its pull requests still show.
  return { issues: rows(issues?.exitCode === 0 ? issues.stdout : "[]"), pulls: rows(pulls.stdout) };
}

function rows(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.slice(0, LIMIT).flatMap(row =>
    Number.isInteger(row?.number) && typeof row.title === "string" && typeof row.url === "string" && row.url.startsWith("https://github.com/")
      ? [{ number: row.number, title: row.title, url: row.url, state: row.isDraft ? "draft" : String(row.state ?? "").toLowerCase() }]
      : [],
  );
}

export function pane({ Box, Text, Link, Button }, view, onRefresh) {
  const section = (title, list) =>
    Box({
      key: title,
      flexDirection: "column",
      children: [
        Text({ bold: true, children: title }),
        ...(list.length
          ? list.map(row => Box({ key: row.url, children: [Link({ href: row.url, label: `#${row.number} ${row.title} · ${row.state}` })] }))
          : [Text({ dimColor: true, children: "None" })]),
      ],
    });
  return Box({
    flexDirection: "column",
    gap: 1,
    children: [
      Box({ flexDirection: "row", gap: 2, children: [Text({ children: view.repo }), Button({ key: "refresh", label: "Refresh", onPress: onRefresh })] }),
      ...(view.loading
        ? [Text({ dimColor: true, children: "Loading…" })]
        : view.error
          ? [Text({ color: "red", children: view.error })]
          : [section("Issues", view.issues), section("Pull requests", view.pulls)]),
    ],
  });
}
