import { readFile } from 'node:fs/promises';
import { marked } from 'marked';

const required = ['BOOKSTACK_URL', 'BOOKSTACK_TOKEN_ID', 'BOOKSTACK_TOKEN_SECRET', 'BOOKSTACK_BOOK_ID', 'GITHUB_EVENT_PATH', 'GITHUB_REPOSITORY', 'GITHUB_TOKEN'];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Не задана переменная ${name}`);
}

const base = process.env.BOOKSTACK_URL.replace(/\/+$/, '');
const bookId = Number(process.env.BOOKSTACK_BOOK_ID);
if (!Number.isSafeInteger(bookId) || bookId < 1) throw new Error('BOOKSTACK_BOOK_ID должен быть положительным числом');
const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
if (!event.issue?.number) throw new Error('Событие не содержит номер Issue');
const number = event.issue.number;
const repo = process.env.GITHUB_REPOSITORY;
const marker = `[GitHub ${repo}#${number}]`;

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status} при запросе ${new URL(url).pathname}: ${text.slice(0, 1000)}`);
  return text ? JSON.parse(text) : null;
}

const issue = await request(`https://api.github.com/repos/${repo}/issues/${number}`, {
  headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'bookstack-kcs-sync' },
});
const headers = {
  Authorization: `Token ${process.env.BOOKSTACK_TOKEN_ID}:${process.env.BOOKSTACK_TOKEN_SECRET}`,
  Accept: 'application/json',
  'Content-Type': 'application/json',
};

// Префикс не меняется при переименовании Issue и связывает задачу со страницей.
const matches = [];
let offset = 0;
while (true) {
  const query = new URLSearchParams({ 'filter[book_id]': String(bookId), count: '100', offset: String(offset) });
  const result = await request(`${base}/api/pages?${query}`, { headers });
  if (!Array.isArray(result.data) || !Number.isFinite(result.total)) throw new Error('Неожиданный формат списка страниц BookStack');
  matches.push(...result.data.filter(page => page.name.startsWith(`${marker} `) || page.name === marker));
  offset += result.data.length;
  if (offset >= result.total || result.data.length === 0) break;
}
if (matches.length > 1) throw new Error(`Обнаружено несколько страниц для ${marker}; устраните дубликаты вручную`);

const labels = issue.labels.map(label => typeof label === 'string' ? label : label.name).filter(Boolean);
const status = issue.state === 'closed' ? 'Закрыта' : 'Открыта';
const source = `## GitHub Issue\n\n[Открыть задачу #${number}](${issue.html_url})\n\n**Статус:** ${status}\n\n**Метки GitHub:** ${labels.join(', ') || 'нет'}\n\n---\n\n${issue.body || 'Описание отсутствует.'}`;
const name = `${marker} ${issue.title}`.slice(0, 255);
const payload = { name, html: marked.parse(source), tags: [{ name: 'github-issue', value: `${repo}#${number}` }] };
if (!matches.length) payload.book_id = bookId;
const method = matches.length ? 'PUT' : 'POST';
const path = matches.length ? `/api/pages/${matches[0].id}` : '/api/pages';
const page = await request(`${base}${path}`, { method, headers, body: JSON.stringify(payload) });
console.log(`${matches.length ? 'Обновлена' : 'Создана'} страница BookStack, ID: ${page.id}; Issue #${number}, статус: ${status}`);
