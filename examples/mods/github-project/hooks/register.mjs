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
    const { Box, Text, Markdown, Button } = $.ui.resolve(e);
    return pane({ Box, Text, Markdown, Button }, view, () => void refresh($));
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
  // With several URLs Git fetches from the first.
  const origin = await $.process.run(["git", "config", "--get-all", "remote.origin.url"], { cwd }).catch(() => undefined);
  const repo = origin?.exitCode === 0 ? repositoryOf(origin.stdout.split("\n")[0]) : undefined;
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
  const [issues, pulls] = await Promise.all([gh("issue", "number,title,state,url"), gh("pr", "number,title,body,state,url,isDraft,closingIssuesReferences")]);
  if (pulls === undefined) return { error: "gh is not installed or did not answer." };
  if (pulls.exitCode !== 0) return { error: "gh could not read this repository. Run `gh auth status` to check the login." };
  // A repository with Issues turned off fails the issue query; its pull requests still show.
  return { issues: rows(issues?.exitCode === 0 ? issues.stdout : "[]"), pulls: rows(pulls.stdout, `https://github.com/${repo}/issues/`) };
}

function rows(text, issuePrefix) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.slice(0, LIMIT).flatMap(row =>
    Number.isInteger(row?.number) && typeof row.title === "string" && typeof row.url === "string" && row.url.startsWith("https://github.com/")
      ? [{
          number: row.number,
          title: row.title,
          url: row.url,
          state: row.isDraft ? "draft" : String(row.state ?? "").toLowerCase(),
          closes: issuePrefix ? closes(row, issuePrefix) : [],
        }]
      : [],
  );
}

const cell = text => String(text).replace(/\s+/g, " ").trim().replace(/[\\`*_[\]<>|]/g, "\\$&");
const ref = row => `[#${row.number}](${encodeURI(row.url)})`;
const table = (head, lines) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...lines.map(line => `| ${line.join(" | ")} |`)].join("\n");

/** One row per issue with the pull requests that close it, then the pull requests that close none of them. */
function tables(issues, pulls) {
  const closing = number => pulls.filter(pr => pr.closes.includes(number));
  const listed = new Set(issues.flatMap(issue => closing(issue.number)));
  const rest = pulls.filter(pr => !listed.has(pr));
  return [
    ...(issues.length
      ? [table(["Issue", "Title", "Pull requests", "State"], issues.map(issue => [
          ref(issue),
          cell(issue.title),
          closing(issue.number).map(pr => `${ref(pr)} ${pr.state}`).join(", ") || "—",
          issue.state,
        ]))]
      : []),
    ...(rest.length ? [table(["Pull request", "Title", "State"], rest.map(pr => [ref(pr), cell(pr.title), pr.state]))] : []),
  ];
}

// GitHub links closing issues only for pull requests into the default branch, so `(#12)` in the title and
// `Closes #12` in the body count too. Only issues of this repository: a pull request may close issues elsewhere.
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi;
function closes(row, issuePrefix) {
  // GitHub names are case-insensitive, and the origin may spell them differently from the API.
  const linked = (Array.isArray(row.closingIssuesReferences) ? row.closingIssuesReferences : []).flatMap(ref =>
    Number.isInteger(ref?.number) && typeof ref.url === "string" && ref.url.toLowerCase() === `${issuePrefix}${ref.number}`.toLowerCase() ? [ref.number] : [],
  );
  const titled = [...row.title.matchAll(/\(#(\d+)\)/g)].map(m => Number(m[1]));
  const body = typeof row.body === "string" ? [...row.body.matchAll(CLOSING)].map(m => Number(m[1])) : [];
  return [...new Set([...linked, ...titled, ...body])];
}

export function pane({ Box, Text, Markdown, Button }, view, onRefresh) {
  const found = view.loading || view.error ? [] : tables(view.issues, view.pulls);
  return Box({
    flexDirection: "column",
    gap: 1,
    children: [
      Box({ flexDirection: "row", gap: 2, children: [Text({ children: view.repo }), Button({ key: "refresh", label: "Refresh", onPress: onRefresh })] }),
      ...(view.loading
        ? [Text({ dimColor: true, children: "Loading…" })]
        : view.error
          ? [Text({ color: "red", children: view.error })]
          : found.length
            ? found.map((text, i) => Markdown({ key: `table-${i}`, text }))
            : [Text({ dimColor: true, children: "No issues or pull requests." })]),
    ],
  });
}
