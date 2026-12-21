// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a message and exits cleanly (cards then use sample data).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: no GITHUB_TOKEN set, skipping. The cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors, null, 2));
  return json.data;
}

const login = config.username;

const base = await gql(
  `query($login: String!) {
    user(login: $login) {
      createdAt
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount weekday } }
        }
      }
    }
  }`,
  { login },
);
const user = base.user;
if (!user) throw new Error(`No GitHub user called ${login}`);

// Repositories (public, owned, not forks), paged.
const repos = [];
let cursor = null;
do {
  const d = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          pageInfo { hasNextPage endCursor }
          nodes {
            name url description stargazerCount
            primaryLanguage { name }
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name } }
            }
          }
        }
      }
    }`,
    { login, cursor },
  );
  const page = d.user.repositories;
  repos.push(...page.nodes);
  cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
} while (cursor);

// All-time commits: one contributions window per year since the account was made.
let commits = 0;
const start = new Date(user.createdAt);
const now = new Date();
for (let y = start.getUTCFullYear(); y <= now.getUTCFullYear(); y++) {
  const from = new Date(Math.max(Date.UTC(y, 0, 1), start.getTime()));
  const to = new Date(Math.min(Date.UTC(y, 11, 31, 23, 59, 59), now.getTime()));
  const d = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
        }
      }
    }`,
    { login, from: from.toISOString(), to: to.toISOString() },
  );
  commits += d.user.contributionsCollection.totalCommitContributions;
}

const languages = {};
for (const r of repos) {
  for (const e of r.languages.edges) languages[e.node.name] = (languages[e.node.name] ?? 0) + e.size;
}

const days = user.contributionsCollection.contributionCalendar.weeks
  .flatMap((w) => w.contributionDays)
  .map((d) => ({ date: d.date, count: d.contributionCount }));

const data = {
  login,
  createdAt: user.createdAt,
  stats: {
    commits,
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    repos: repos.length,
    followers: user.followers.totalCount,
  },
  languages,
  calendar: {
    total: user.contributionsCollection.contributionCalendar.totalContributions,
    days,
  },
  repos: Object.fromEntries(
    repos.map((r) => [r.name.toLowerCase(), { stars: r.stargazerCount, language: r.primaryLanguage?.name ?? null }]),
  ),
};

await mkdir(path.join(dir, 'data'), { recursive: true });
await writeFile(path.join(dir, 'data', 'github.json'), JSON.stringify(data, null, 2));
console.log(
  `fetch: saved ${login}: ${data.stats.commits} commits, ${data.stats.prs} PRs, ${data.stats.issues} issues, ` +
    `${data.stats.stars} stars, ${data.stats.repos} repos, ${data.calendar.total} contributions this year.`,
);
