// 電子書斎 rev8
// ローカルファーストPWA版。既存rev6データを守るため、localStorageキーは変更しません。
const STORAGE_KEY = 'denshosai-rev6-state';
const APP_VERSION = 'rev8';

const uiState = {
  libraryQuery: '',
  libraryShelf: 'all',
  libraryCapture: 'all',
  libraryOwned: 'all',
  libraryTodo: 'all',
  notesQuery: '',
  notesTag: 'all',
};

const shelfLabels = {
  new_release: '新刊候補',
  wishlist: 'ほしい本',
  backlog: '積読',
  reading_now: '読書中',
  finished: '読了',
};

const captureLabels = {
  unstarted: '未着手',
  memo_only: 'メモだけあり',
  in_progress: '抜き書き途中',
  organized: 'ある程度整理済み',
};

const priorityOptions = ['高', '中', '低'];

const bulkTsvColumns = ['title', 'author', 'publisher', 'isbn', 'status', 'tags', 'memo'];
const shelfAliases = {
  新刊候補: 'new_release',
  ほしい本: 'wishlist',
  積読: 'backlog',
  読書中: 'reading_now',
  読了: 'finished',
};

const aiShelfPrompt = `以下の本棚写真またはメモから、読み取れる本を一覧化してください。
不確かなものは無理に補完せず、memoに「要確認」と書いてください。

出力はTSV形式にしてください。
列区切りはタブにしてください。
セル内改行は使わないでください。
コードブロックは使わないでください。

出力列：
title	author	publisher	isbn	status	tags	memo

ルール：
- titleは必須
- author, publisher, isbn が不明なら空欄でよい
- statusは、ほしい本 / 積読 / 読書中 / 読了 のいずれか。不明なら「ほしい本」
- tagsはカンマ区切り
- 読み取りに自信がない場合は memo に「要確認」と書く`;

function generateId(prefix = 'id') {
  return `${prefix}-${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16).slice(-4)}`;
}

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

function nowString() {
  const dt = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function normalize(text) {
  return String(text || '').normalize('NFKC').toLowerCase().trim();
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseTags(text) {
  return String(text || '')
    .split(/[\n,、]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item, index, arr) => arr.findIndex((x) => normalize(x) === normalize(item)) === index);
}

function tagsToText(tags) {
  return (Array.isArray(tags) ? tags : []).join(', ');
}

function normalizeISBN(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\s\-ー―‐–—]/g, '')
    .toUpperCase();
}

function isValidISBN(value) {
  const isbn = normalizeISBN(value);
  return /^\d{13}$/.test(isbn) || /^\d{9}[\dX]$/.test(isbn);
}

function normalizeDateLike(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length >= 8) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  if (digits.length === 6) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}`;
  if (digits.length === 4) return digits;
  return raw;
}

function getCoverUrl(book) {
  return String(book?.cover_url || book?.coverUrl || book?.imageUrl || book?.image_url || book?.cover || '').trim();
}

function getTags(book) {
  if (Array.isArray(book?.tags)) return book.tags.filter(Boolean);
  if (typeof book?.tags === 'string') return parseTags(book.tags);
  return [];
}

function firstCharForCover(title) {
  const text = String(title || '本').trim();
  return text ? text[0] : '本';
}

function isUnorganizedBook(book) {
  return !String(book.author || '').trim()
    || !String(book.publisher || '').trim()
    || !String(book.isbn || '').trim()
    || !getCoverUrl(book)
    || getTags(book).length === 0;
}

function isAmazonProductUrl(value) {
  const url = String(value || '').trim();
  if (!url) return false;
  const lower = url.toLowerCase();
  const looksAmazon = lower.includes('amazon.') || lower.includes('amzn.to');
  const looksImageAsset = lower.includes('images-amazon.com') || lower.includes('m.media-amazon.com/images') || /\.(jpg|jpeg|png|webp)(\?|$)/.test(lower);
  return looksAmazon && !looksImageAsset;
}

async function fetchOpenBdByISBN(isbnInput) {
  const isbn = normalizeISBN(isbnInput);
  if (!isValidISBN(isbn)) {
    throw new Error('ISBNは、ハイフンを除いて13桁、または10桁で入力してください。');
  }

  const endpoint = `https://api.openbd.jp/v1/get?isbn=${encodeURIComponent(isbn)}`;
  const response = await fetch(endpoint, { cache: 'no-store' });
  if (!response.ok) throw new Error('openBD APIに接続できませんでした。タイトルだけで仮登録できます。');

  const payload = await response.json();
  const item = Array.isArray(payload) ? payload[0] : null;
  if (!item) throw new Error('書誌情報が見つかりませんでした。タイトルだけで仮登録できます。');

  const summary = item.summary || {};
  const onix = item.onix || {};
  const titleText = onix?.DescriptiveDetail?.TitleDetail?.TitleElement?.TitleText?.content || '';
  const contributors = onix?.DescriptiveDetail?.Contributor || [];
  const authorFromOnix = Array.isArray(contributors)
    ? contributors.map((c) => c.PersonName?.content || c.CorporateName?.content || '').filter(Boolean).join('、')
    : '';

  return {
    isbn: summary.isbn || isbn,
    title: summary.title || titleText || '',
    author: summary.author || authorFromOnix || '',
    publisher: summary.publisher || '',
    release_date: normalizeDateLike(summary.pubdate || ''),
    cover_url: summary.cover || '',
    source: 'openbd',
  };
}

function setFormValue(form, name, value, overwrite = false) {
  const field = form.elements[name];
  if (!field || value === undefined || value === null || value === '') return false;
  const current = String(field.value || '').trim();
  if (overwrite || !current) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return false;
}

function shelfFromStatus(value) {
  const raw = String(value || '').trim();
  if (!raw) return 'wishlist';
  if (shelfAliases[raw]) return shelfAliases[raw];
  const normalized = normalize(raw);
  const matched = Object.entries(shelfLabels).find(([key, label]) => normalize(key) === normalized || normalize(label) === normalized);
  return matched ? matched[0] : 'wishlist';
}

function parseBulkTsv(text) {
  const cleanedLines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed && !trimmed.startsWith('```');
    });

  if (!cleanedLines.length) return [];

  const rows = cleanedLines.map((line) => line.split('\t'));
  const firstRow = rows[0].map((cell) => normalize(cell));
  const hasHeader = firstRow.includes('title') && bulkTsvColumns.some((column) => firstRow.includes(column));
  const headerIndex = new Map();
  if (hasHeader) {
    bulkTsvColumns.forEach((column) => headerIndex.set(column, firstRow.indexOf(column)));
  }

  const dataRows = hasHeader ? rows.slice(1) : rows;
  return dataRows
    .map((cells) => {
      const get = (column) => {
        const index = hasHeader ? headerIndex.get(column) : bulkTsvColumns.indexOf(column);
        return index >= 0 ? String(cells[index] || '').trim() : '';
      };
      return {
        id: generateId('candidate'),
        selected: true,
        title: get('title'),
        author: get('author'),
        publisher: get('publisher'),
        isbn: normalizeISBN(get('isbn')),
        release_date: '',
        shelf: shelfFromStatus(get('status')),
        tags: get('tags'),
        memo: get('memo'),
        cover_url: '',
        fetchStatus: '',
      };
    })
    .filter((candidate) => candidate.title);
}

function migrateNote(note = {}) {
  return {
    id: note.id || generateId('note'),
    page: String(note.page || ''),
    quote: String(note.quote || ''),
    comment: String(note.comment || ''),
    tags: Array.isArray(note.tags) ? note.tags.filter(Boolean) : parseTags(note.tags || ''),
    created_at: String(note.created_at || note.createdAt || nowString()),
  };
}

function migrateBook(book = {}) {
  const migrated = {
    id: book.id || generateId('book'),
    title: String(book.title || 'タイトル未設定'),
    author: String(book.author || ''),
    publisher: String(book.publisher || ''),
    release_date: String(book.release_date || book.releaseDate || ''),
    memo: String(book.memo || ''),
    tags: getTags(book),
    priority: priorityOptions.includes(book.priority) ? book.priority : '中',
    owned: Boolean(book.owned),
    read: Boolean(book.read),
    shelf: shelfLabels[book.shelf] ? book.shelf : 'wishlist',
    isbn: normalizeISBN(book.isbn || book.isbn13 || book.isbn10 || ''),
    source: String(book.source || 'mobile'),
    cover_url: getCoverUrl(book),
    external_url: String(book.external_url || book.externalUrl || book.url || ''),
    review: String(book.review || ''),
    rating: String(book.rating || ''),
    added_at: String(book.added_at || book.addedAt || todayString()),
    finished_date: String(book.finished_date || book.finishedDate || ''),
    capture_status: captureLabels[book.capture_status] ? book.capture_status : 'unstarted',
    organize_status: String(book.organize_status || book.organizeStatus || ''),
    reading_notes: Array.isArray(book.reading_notes) ? book.reading_notes.map(migrateNote) : [],
  };

  if (migrated.shelf === 'finished') migrated.read = true;
  if (migrated.read && !migrated.finished_date) migrated.finished_date = todayString();
  if (!migrated.organize_status) migrated.organize_status = isUnorganizedBook(migrated) ? 'unorganized' : 'organized';
  return migrated;
}

function seedState() {
  const seed = window.REV6_SEED_DATA || { version: 1, books: [] };
  return {
    version: 1,
    app_version: APP_VERSION,
    updated_at: nowString(),
    books: Array.isArray(seed.books) ? seed.books.map(migrateBook) : [],
  };
}

function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    const initial = seedState();
    saveState(initial);
    return initial;
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const state = { version: 1, app_version: APP_VERSION, updated_at: nowString(), books: parsed.map(migrateBook) };
      saveState(state);
      return state;
    }
    const state = {
      version: parsed.version || 1,
      app_version: APP_VERSION,
      updated_at: parsed.updated_at || nowString(),
      books: Array.isArray(parsed.books) ? parsed.books.map(migrateBook) : [],
    };
    saveState(state);
    return state;
  } catch (error) {
    console.error(error);
    const fallback = seedState();
    saveState(fallback);
    return fallback;
  }
}

function saveState(nextState) {
  nextState.app_version = APP_VERSION;
  nextState.updated_at = nowString();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
}

let state = loadState();
let bulkSourceText = '';
let bulkCandidates = [];
let bulkOverwriteFetched = false;

function getBookById(bookId) {
  return state.books.find((book) => book.id === bookId) || null;
}

function duplicateMessagesForCandidate(candidate, index) {
  const messages = [];
  const titleKey = normalize(candidate.title);
  const isbnKey = normalizeISBN(candidate.isbn);

  if (titleKey && state.books.some((book) => normalize(book.title) === titleKey)) {
    messages.push('既存本とタイトル一致');
  }
  if (isbnKey && state.books.some((book) => normalizeISBN(book.isbn) === isbnKey)) {
    messages.push('既存本とISBN一致');
  }
  if (titleKey && bulkCandidates.some((other, otherIndex) => otherIndex !== index && normalize(other.title) === titleKey)) {
    messages.push('貼り付け内でタイトル重複');
  }
  if (isbnKey && bulkCandidates.some((other, otherIndex) => otherIndex !== index && normalizeISBN(other.isbn) === isbnKey)) {
    messages.push('貼り付け内でISBN重複');
  }

  return messages;
}

function updateBulkCandidateFromField(field) {
  const card = field.closest('.bulk-candidate');
  if (!card) return;
  const index = Number(card.dataset.index);
  const candidate = bulkCandidates[index];
  const fieldName = field.dataset.bulkField;
  if (!candidate || !fieldName) return;

  if (fieldName === 'selected') candidate.selected = field.checked;
  else if (fieldName === 'isbn') candidate.isbn = normalizeISBN(field.value);
  else if (fieldName === 'shelf') candidate.shelf = shelfLabels[field.value] ? field.value : 'wishlist';
  else candidate[fieldName] = field.value;
}

function syncBulkCandidatesFromDom() {
  document.querySelectorAll('.bulk-candidate [data-bulk-field]').forEach(updateBulkCandidateFromField);
  bulkOverwriteFetched = document.getElementById('bulk-overwrite-fetched')?.checked || false;
}

function fillCandidateFromOpenBd(candidate, data, overwrite = false) {
  if (!candidate || !data) return 0;
  let filled = 0;
  const assign = (key, value) => {
    if (value === undefined || value === null || value === '') return;
    if (overwrite || !String(candidate[key] || '').trim()) {
      candidate[key] = value;
      filled += 1;
    }
  };

  assign('isbn', normalizeISBN(data.isbn || ''));
  assign('title', data.title || '');
  assign('author', data.author || '');
  assign('publisher', data.publisher || '');
  assign('release_date', data.release_date || '');
  assign('cover_url', data.cover_url || '');
  return filled;
}

function bookFromBulkCandidate(candidate) {
  const shelf = shelfLabels[candidate.shelf] ? candidate.shelf : 'wishlist';
  return migrateBook({
    id: generateId('book'),
    title: candidate.title,
    author: candidate.author,
    publisher: candidate.publisher,
    release_date: candidate.release_date || '',
    memo: candidate.memo,
    tags: parseTags(candidate.tags),
    priority: '中',
    owned: false,
    read: shelf === 'finished',
    shelf,
    isbn: candidate.isbn,
    source: 'ai-tsv',
    cover_url: candidate.cover_url || '',
    external_url: '',
    review: '',
    rating: '',
    added_at: todayString(),
    finished_date: shelf === 'finished' ? todayString() : '',
    capture_status: 'unstarted',
    organize_status: 'unorganized',
    reading_notes: [],
  });
}

function getAllNoteTags() {
  const tags = [];
  state.books.forEach((book) => {
    (book.reading_notes || []).forEach((note) => {
      (note.tags || []).forEach((tag) => {
        if (!tags.some((item) => normalize(item) === normalize(tag))) tags.push(tag);
      });
    });
  });
  return tags.sort((a, b) => a.localeCompare(b, 'ja'));
}

function flattenNotes() {
  const items = [];
  state.books.forEach((book) => {
    (book.reading_notes || []).forEach((note) => {
      items.push({
        ...note,
        bookId: book.id,
        bookTitle: book.title,
        bookAuthor: book.author,
        bookCover: getCoverUrl(book),
        bookShelf: book.shelf,
      });
    });
  });
  return items.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function parseHash() {
  const hash = location.hash || '#/library';
  const cleaned = hash.replace(/^#/, '');
  const [pathPart, queryPart] = cleaned.split('?');
  const path = pathPart || '/library';
  const segments = path.split('/').filter(Boolean);
  const query = new URLSearchParams(queryPart || '');
  return { path, segments, query };
}

function navigate(path) {
  location.hash = path;
}

function summaryCounts() {
  return {
    total: state.books.length,
    reading_now: state.books.filter((b) => b.shelf === 'reading_now').length,
    backlog: state.books.filter((b) => b.shelf === 'backlog').length,
    wishlist: state.books.filter((b) => b.shelf === 'wishlist').length,
    finished: state.books.filter((b) => b.shelf === 'finished').length,
    unstartedCapture: state.books.filter((b) => b.capture_status === 'unstarted').length,
    unorganized: state.books.filter(isUnorganizedBook).length,
    noCover: state.books.filter((b) => !getCoverUrl(b)).length,
    noIsbn: state.books.filter((b) => !String(b.isbn || '').trim()).length,
    notes: flattenNotes().length,
  };
}

function filterBooks() {
  const query = normalize(uiState.libraryQuery);
  return state.books.filter((book) => {
    if (uiState.libraryShelf !== 'all' && book.shelf !== uiState.libraryShelf) return false;
    if (uiState.libraryCapture !== 'all' && book.capture_status !== uiState.libraryCapture) return false;
    if (uiState.libraryOwned === 'owned' && !book.owned) return false;
    if (uiState.libraryOwned === 'not_owned' && book.owned) return false;
    if (uiState.libraryTodo === 'unorganized' && !isUnorganizedBook(book)) return false;
    if (uiState.libraryTodo === 'no_cover' && getCoverUrl(book)) return false;
    if (uiState.libraryTodo === 'no_isbn' && String(book.isbn || '').trim()) return false;

    if (!query) return true;
    const haystack = normalize([
      book.title,
      book.author,
      book.publisher,
      book.isbn,
      book.memo,
      book.review,
      tagsToText(book.tags),
    ].join(' '));
    return haystack.includes(query);
  });
}

function filterNotes() {
  const query = normalize(uiState.notesQuery);
  return flattenNotes().filter((note) => {
    if (uiState.notesTag !== 'all' && !(note.tags || []).some((tag) => normalize(tag) === normalize(uiState.notesTag))) {
      return false;
    }
    if (!query) return true;
    const haystack = normalize([
      note.quote,
      note.comment,
      note.page,
      tagsToText(note.tags),
      note.bookTitle,
      note.bookAuthor,
    ].join(' '));
    return haystack.includes(query);
  });
}

function statusBadge(text, tone = 'soft') {
  return `<span class="badge badge--${tone}">${escapeHtml(text)}</span>`;
}

function coverMarkup(book, size = 'm') {
  const coverUrl = getCoverUrl(book);
  if (coverUrl) {
    return `<img class="cover cover--${size}" src="${escapeHtml(coverUrl)}" alt="${escapeHtml(book.title)}の表紙" loading="lazy">`;
  }
  return `<div class="cover cover--${size} cover--placeholder"><span class="cover-placeholder__initial">${escapeHtml(firstCharForCover(book.title))}</span><span class="cover-placeholder__label">表紙はあとで</span><small>仮置きの本</small></div>`;
}

function bookCard(book) {
  const unorganized = isUnorganizedBook(book);
  return `
    <article class="book-card ${unorganized ? 'book-card--unorganized' : ''}">
      <a class="book-card__cover" href="#/book/${encodeURIComponent(book.id)}">${coverMarkup(book, 'm')}</a>
      <div class="book-card__body">
        <div class="book-card__topline">
          ${statusBadge(shelfLabels[book.shelf] || book.shelf, 'accent')}
          ${statusBadge(captureLabels[book.capture_status] || '未設定', 'soft')}
          ${unorganized ? statusBadge('あとで整理', 'paper') : ''}
        </div>
        <a class="book-card__title" href="#/book/${encodeURIComponent(book.id)}">${escapeHtml(book.title)}</a>
        <p class="book-card__meta">${escapeHtml(book.author || '著者未設定')} ・ ${escapeHtml(book.publisher || '出版社未設定')}</p>
        <p class="book-card__memo">${escapeHtml(book.memo || 'まだメモはありません。')}</p>
        <div class="book-card__foot">
          <span>${book.reading_notes.length}件の抜き書き</span>
          <a href="#/note/new?book=${encodeURIComponent(book.id)}">採集する</a>
        </div>
      </div>
    </article>
  `;
}

function renderLibraryView() {
  const counts = summaryCounts();
  const books = filterBooks();
  return `
    <section class="hero">
      <div>
        <p class="eyebrow">rev8 / quick shelf</p>
        <h1>電子書斎</h1>
        <p class="lead">本棚写真やメモから、タイトルだけでも仮置きできる書斎です。</p>
      </div>
      <div class="hero-actions">
        <a class="button" href="#/book/new">本を追加</a>
        <a class="button button--ghost" href="#/bulk">AI一括登録</a>
        <a class="button button--ghost" href="#/note/new">クイック採集</a>
      </div>
    </section>

    <section class="summary-grid">
      <article class="summary-card"><span class="summary-card__number">${counts.total}</span><span class="summary-card__label">登録本</span></article>
      <article class="summary-card"><span class="summary-card__number">${counts.reading_now}</span><span class="summary-card__label">読書中</span></article>
      <article class="summary-card"><span class="summary-card__number">${counts.unorganized}</span><span class="summary-card__label">あとで整理</span></article>
      <article class="summary-card"><span class="summary-card__number">${counts.notes}</span><span class="summary-card__label">抜き書き総数</span></article>
    </section>

    <section class="panel">
      <div class="panel__header">
        <h2>探す・絞り込む</h2>
        <p>書名、著者、タグ、メモで探せます。未整理・表紙未設定・ISBN未登録の本もここで見つけられます。</p>
      </div>
      <div class="filter-grid filter-grid--rev7">
        <label class="field"><span>キーワード</span><input id="library-query" type="search" placeholder="書名・著者・タグ・メモ" value="${escapeHtml(uiState.libraryQuery)}"></label>
        <label class="field"><span>棚</span><select id="library-shelf"><option value="all">すべて</option>${Object.entries(shelfLabels).map(([key, label]) => `<option value="${key}" ${uiState.libraryShelf === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <label class="field"><span>抜き書き進捗</span><select id="library-capture"><option value="all">すべて</option>${Object.entries(captureLabels).map(([key, label]) => `<option value="${key}" ${uiState.libraryCapture === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <label class="field"><span>所有状態</span><select id="library-owned"><option value="all">すべて</option><option value="owned" ${uiState.libraryOwned === 'owned' ? 'selected' : ''}>所有</option><option value="not_owned" ${uiState.libraryOwned === 'not_owned' ? 'selected' : ''}>未所有</option></select></label>
        <label class="field"><span>あとで整える</span><select id="library-todo"><option value="all">すべて</option><option value="unorganized" ${uiState.libraryTodo === 'unorganized' ? 'selected' : ''}>未整理</option><option value="no_cover" ${uiState.libraryTodo === 'no_cover' ? 'selected' : ''}>表紙未設定</option><option value="no_isbn" ${uiState.libraryTodo === 'no_isbn' ? 'selected' : ''}>ISBN未登録</option></select></label>
      </div>
      <div class="inline-actions"><button class="button button--ghost" id="clear-library-filters" type="button">絞り込みを解除</button><span class="muted">${books.length}冊表示中</span></div>
    </section>

    <section class="book-list">
      ${books.length ? books.map(bookCard).join('') : `<div class="empty-state"><p>条件に合う本がありません。</p></div>`}
    </section>
  `;
}

function renderBookDetail(book) {
  if (!book) {
    return `<section class="empty-state"><p>本が見つかりませんでした。</p><a class="button" href="#/library">一覧へ戻る</a></section>`;
  }
  return `
    <section class="detail-hero panel">
      <div class="detail-cover">${coverMarkup(book, 'l')}</div>
      <div class="detail-main">
        <p class="eyebrow">${escapeHtml(shelfLabels[book.shelf] || '未分類')}</p>
        <h1>${escapeHtml(book.title)}</h1>
        <p class="detail-meta">${escapeHtml(book.author || '著者未設定')} ・ ${escapeHtml(book.publisher || '出版社未設定')}</p>
        <div class="badge-row">
          ${statusBadge(captureLabels[book.capture_status] || '未設定', 'soft')}
          ${statusBadge(book.owned ? '所有' : '未所有', 'soft')}
          ${statusBadge(book.read ? '読了' : '未読', 'soft')}
          ${isUnorganizedBook(book) ? statusBadge('あとで整理', 'paper') : ''}
        </div>
        <p class="detail-memo">${escapeHtml(book.memo || 'まだメモはありません。')}</p>
        <div class="inline-actions">
          <a class="button" href="#/note/new?book=${encodeURIComponent(book.id)}">この本に採集する</a>
          <a class="button button--ghost" href="#/book/edit/${encodeURIComponent(book.id)}">本を編集</a>
        </div>
      </div>
    </section>

    <section class="panel detail-grid">
      <div>
        <h2>本の情報</h2>
        <dl class="meta-list">
          <div><dt>発売日</dt><dd>${escapeHtml(book.release_date || '未設定')}</dd></div>
          <div><dt>ISBN</dt><dd>${escapeHtml(book.isbn || '未設定')}</dd></div>
          <div><dt>優先度</dt><dd>${escapeHtml(book.priority || '中')}</dd></div>
          <div><dt>登録日</dt><dd>${escapeHtml(book.added_at || '未設定')}</dd></div>
          <div><dt>読了日</dt><dd>${escapeHtml(book.finished_date || '未設定')}</dd></div>
          <div><dt>タグ</dt><dd>${book.tags.length ? book.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join(' ') : 'なし'}</dd></div>
        </dl>
        ${book.review ? `<div class="review-box"><h3>感想</h3><p>${escapeHtml(book.review)}</p></div>` : ''}
      </div>
      <div>
        <h2>抜き書き (${book.reading_notes.length})</h2>
        ${book.reading_notes.length ? book.reading_notes.slice().sort((a,b)=>(b.created_at||'').localeCompare(a.created_at||'')).map((note) => `
          <article class="note-card">
            <div class="note-card__top">${note.page ? `<span>${escapeHtml(note.page)}</span>` : '<span>ページ未設定</span>'}<span>${escapeHtml(note.created_at || '')}</span></div>
            ${note.quote ? `<blockquote>${escapeHtml(note.quote)}</blockquote>` : ''}
            ${note.comment ? `<p class="note-comment">${escapeHtml(note.comment)}</p>` : ''}
            ${(note.tags || []).length ? `<div class="tag-row">${note.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
          </article>
        `).join('') : `<div class="empty-state"><p>まだ採集はありません。まずは一言メモだけでも大丈夫です。</p></div>`}
      </div>
    </section>
  `;
}

function renderBookForm(book) {
  const isEdit = Boolean(book);
  const target = book || {
    title: '', author: '', publisher: '', release_date: '', memo: '', tags: [], priority: '中',
    owned: false, read: false, shelf: 'wishlist', isbn: '', cover_url: '', external_url: '', review: '', rating: '',
    capture_status: 'unstarted', finished_date: '', source: 'mobile',
  };
  return `
    <section class="panel form-panel">
      <div class="panel__header">
        <p class="eyebrow">${isEdit ? '編集' : 'かんたん登録'}</p>
        <h1>${isEdit ? '本を編集する' : '本を追加する'}</h1>
        <p>タイトルだけでも保存できます。ISBNが分かると、書誌情報と表紙を自動で補完できます。</p>
      </div>
      <form id="book-form" class="stack-form">
        <input type="hidden" name="book_id" value="${escapeHtml(book?.id || '')}">
        <input type="hidden" name="source" value="${escapeHtml(target.source || 'mobile')}">
        <label class="field field--primary"><span>タイトル *</span><input name="title" required placeholder="まずは書名だけでもOK" value="${escapeHtml(target.title)}"></label>
        <div class="isbn-box">
          <label class="field"><span>ISBN</span><input name="isbn" inputmode="numeric" autocomplete="off" placeholder="978... / ハイフンありでもOK" value="${escapeHtml(target.isbn)}"></label>
          <div class="inline-actions isbn-actions">
            <button class="button button--ghost" id="fetch-isbn" type="button">ISBNから取得</button>
            <label class="mini-check"><input type="checkbox" id="overwrite-fetched"> <span>入力済みも上書き</span></label>
          </div>
          <p class="form-hint" id="isbn-status">取得できなくても、タイトルだけで仮登録できます。</p>
        </div>
        <label class="field"><span>著者</span><input name="author" value="${escapeHtml(target.author)}"></label>
        <label class="field"><span>出版社</span><input name="publisher" value="${escapeHtml(target.publisher)}"></label>
        <label class="field"><span>発売日・出版日</span><input name="release_date" placeholder="2026-04-19" value="${escapeHtml(target.release_date)}"></label>
        <label class="field"><span>棚</span><select name="shelf">${Object.entries(shelfLabels).map(([key, label]) => `<option value="${key}" ${target.shelf === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <label class="field"><span>ひとことメモ</span><textarea name="memo" rows="3" placeholder="本屋で気になった理由、今の一言だけでもOK">${escapeHtml(target.memo)}</textarea></label>
        <div class="cover-editor">
          <label class="field"><span>表紙画像URL</span><input name="cover_url" inputmode="url" placeholder="https://...jpg / ISBN取得でも自動入力" value="${escapeHtml(getCoverUrl(target))}"></label>
          <div class="cover-preview-wrap"><div id="cover-preview" class="cover-preview"></div><p class="form-hint" id="cover-url-hint">表紙URLを貼るとプレビューします。Amazonの商品ページURLは画像URLではないため表示できないことがあります。</p></div>
        </div>
        <label class="field"><span>タグ</span><input name="tags" value="${escapeHtml(tagsToText(target.tags))}" placeholder="海外文学, 習慣, 構造化思考"></label>
        <details class="more-fields">
          <summary>詳細項目を開く</summary>
          <div class="field-grid">
            <label class="field"><span>優先度</span><select name="priority">${priorityOptions.map((value) => `<option value="${value}" ${target.priority === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
            <label class="field"><span>抜き書き進捗</span><select name="capture_status">${Object.entries(captureLabels).map(([key, label]) => `<option value="${key}" ${target.capture_status === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
          </div>
          <div class="toggle-grid"><label class="toggle"><input type="checkbox" name="owned" ${target.owned ? 'checked' : ''}><span>所有している</span></label><label class="toggle"><input type="checkbox" name="read" ${target.read ? 'checked' : ''}><span>読了した</span></label></div>
          <label class="field"><span>外部リンク</span><input name="external_url" value="${escapeHtml(target.external_url)}"></label>
          <label class="field"><span>感想</span><textarea name="review" rows="4">${escapeHtml(target.review)}</textarea></label>
          <label class="field"><span>評価</span><input name="rating" value="${escapeHtml(target.rating)}" placeholder="5/5"></label>
          <label class="field"><span>読了日</span><input name="finished_date" value="${escapeHtml(target.finished_date)}" placeholder="2026-04-19"></label>
        </details>
        <div class="inline-actions"><button class="button" type="submit">${isEdit ? '更新する' : '仮登録する'}</button><a class="button button--ghost" href="${isEdit ? `#/book/${encodeURIComponent(book.id)}` : '#/library'}">キャンセル</a></div>
      </form>
    </section>
  `;
}

function bulkCandidateCard(candidate, index) {
  const issues = duplicateMessagesForCandidate(candidate, index);
  const checked = candidate.selected !== false;
  const issueMarkup = issues.length
    ? `<p class="bulk-warning">重複かも: ${issues.map(escapeHtml).join(' / ')}</p>`
    : '<p class="form-hint">新規候補として登録できます。</p>';

  return `
    <article class="bulk-candidate" data-index="${index}">
      <div class="bulk-candidate__head">
        <label class="mini-check"><input type="checkbox" data-bulk-field="selected" ${checked ? 'checked' : ''}> <span>登録する</span></label>
        <div class="bulk-candidate__badges">
          ${statusBadge(`候補 ${index + 1}`, 'soft')}
          ${issues.length ? statusBadge('重複かも', 'danger') : statusBadge('OK', 'accent')}
          ${candidate.cover_url ? statusBadge('表紙候補あり', 'paper') : ''}
        </div>
      </div>
      ${issueMarkup}
      <div class="bulk-candidate__grid">
        <label class="field field--primary"><span>タイトル *</span><input data-bulk-field="title" value="${escapeHtml(candidate.title)}" placeholder="タイトルだけでもOK"></label>
        <label class="field"><span>著者</span><input data-bulk-field="author" value="${escapeHtml(candidate.author)}"></label>
        <label class="field"><span>出版社</span><input data-bulk-field="publisher" value="${escapeHtml(candidate.publisher)}"></label>
        <label class="field"><span>ISBN</span><input data-bulk-field="isbn" inputmode="numeric" value="${escapeHtml(candidate.isbn)}" placeholder="978... / ハイフンありでもOK"></label>
        <label class="field"><span>発売日・出版日</span><input data-bulk-field="release_date" value="${escapeHtml(candidate.release_date || '')}" placeholder="2026-04-19"></label>
        <label class="field"><span>棚</span><select data-bulk-field="shelf">${Object.entries(shelfLabels).map(([key, label]) => `<option value="${key}" ${candidate.shelf === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <label class="field"><span>タグ</span><input data-bulk-field="tags" value="${escapeHtml(candidate.tags)}" placeholder="読書術, ノート"></label>
        <label class="field"><span>表紙URL</span><input data-bulk-field="cover_url" inputmode="url" value="${escapeHtml(candidate.cover_url || '')}" placeholder="ISBN取得で入ることがあります"></label>
        <label class="field bulk-candidate__memo"><span>メモ</span><textarea data-bulk-field="memo" rows="3" placeholder="要確認、あとで調べる等">${escapeHtml(candidate.memo)}</textarea></label>
      </div>
      <div class="inline-actions">
        <button class="button button--ghost bulk-fetch-isbn" type="button" data-index="${index}">ISBN取得を試す</button>
        <span class="form-hint">${escapeHtml(candidate.fetchStatus || '大量取得は避け、必要な候補だけ1冊ずつ補完してください。')}</span>
      </div>
    </article>
  `;
}

function renderBulkImportView() {
  const selectedCount = bulkCandidates.filter((candidate) => candidate.selected !== false).length;
  const duplicateCount = bulkCandidates.filter((candidate, index) => duplicateMessagesForCandidate(candidate, index).length > 0).length;
  const sampleTsv = 'title\tauthor\tpublisher\tisbn\tstatus\ttags\tmemo\n読書ノートの作り方\t山田太郎\tサンプル出版\t9784000000001\t積読\t読書術,ノート\t本屋で気になった\n小さな習慣の本\t\t\t\tほしい本\t習慣\tタイトルだけ仮登録';

  return `
    <section class="panel">
      <div class="panel__header">
        <p class="eyebrow">rev8 / AI bulk import</p>
        <h1>AI一括登録</h1>
        <p>本棚写真・手入力メモ・ChatGPT出力から、まとめて仮置きできます。まずタイトルだけでOKです。あとで未整理・表紙未設定・ISBN未登録フィルターから整えられます。</p>
      </div>
      <div class="inline-actions">
        <a class="button button--ghost" href="#/library">本棚へ戻る</a>
        <a class="button button--ghost" href="#/book/new">1冊ずつ追加</a>
      </div>
    </section>

    <section class="panel stack-panel">
      <div class="panel__header">
        <h2>ChatGPTへ渡すプロンプト</h2>
        <p>本棚写真やメモを渡して、下の形式でTSVを作ってもらいます。</p>
      </div>
      <label class="field"><span>プロンプト例</span><textarea id="ai-prompt" rows="12" readonly>${escapeHtml(aiShelfPrompt)}</textarea></label>
      <div class="inline-actions"><button class="button button--ghost" id="copy-ai-prompt" type="button">プロンプトをコピー</button><span class="form-hint" id="copy-ai-prompt-status">写真はChatGPT側に渡し、このアプリにはTSVだけ貼り付けます。</span></div>
    </section>

    <section class="panel stack-panel">
      <div class="panel__header">
        <h2>TSVを貼り付ける</h2>
        <p>列は title / author / publisher / isbn / status / tags / memo です。titleだけ入っていれば候補にします。</p>
      </div>
      <label class="field"><span>TSV貼り付け欄</span><textarea id="bulk-tsv" rows="10" placeholder="${escapeHtml(sampleTsv)}">${escapeHtml(bulkSourceText)}</textarea></label>
      <div class="inline-actions">
        <button class="button" id="parse-bulk-tsv" type="button">読み取り</button>
        <button class="button button--ghost" id="clear-bulk-tsv" type="button">候補をクリア</button>
      </div>
    </section>

    <section class="bulk-summary">
      ${bulkCandidates.length ? `
        <div class="summary-grid summary-grid--small">
          <article class="summary-card"><span class="summary-card__number">${bulkCandidates.length}</span><span class="summary-card__label">候補</span></article>
          <article class="summary-card"><span class="summary-card__number">${selectedCount}</span><span class="summary-card__label">登録対象</span></article>
          <article class="summary-card"><span class="summary-card__number">${duplicateCount}</span><span class="summary-card__label">重複かも</span></article>
          <article class="summary-card"><span class="summary-card__number">${bulkCandidates.filter((candidate) => !candidate.isbn).length}</span><span class="summary-card__label">ISBN未登録</span></article>
        </div>
        <div class="panel stack-panel">
          <div class="panel__header">
            <h2>登録候補を確認する</h2>
            <p>チェックした候補だけ追加します。重複かも表示があるものは、登録前にタイトルやISBNを確認してください。</p>
          </div>
          <label class="mini-check"><input type="checkbox" id="bulk-overwrite-fetched" ${bulkOverwriteFetched ? 'checked' : ''}> <span>ISBN取得時、入力済みも上書き</span></label>
          <div class="bulk-candidate-list">${bulkCandidates.map(bulkCandidateCard).join('')}</div>
          <div class="inline-actions">
            <button class="button" id="register-bulk-candidates" type="button">選択した候補を一括登録</button>
            <span class="form-hint">登録後は、保存画面からバックアップを書き出してください。</span>
          </div>
        </div>
      ` : `<div class="empty-state"><p>TSVを貼って「読み取り」を押すと、ここに登録候補が表示されます。</p></div>`}
    </section>
  `;
}

function renderNoteForm(preselectedBookId = '') {
  const options = state.books
    .slice()
    .sort((a, b) => a.title.localeCompare(b.title, 'ja'))
    .map((book) => `<option value="${book.id}" ${book.id === preselectedBookId ? 'selected' : ''}>${escapeHtml(book.title)} / ${escapeHtml(book.author)}</option>`)
    .join('');

  return `
    <section class="panel form-panel">
      <div class="panel__header">
        <p class="eyebrow">quick capture</p>
        <h1>抜き書きを追加する</h1>
        <p>完璧に整えなくて大丈夫です。本文がなくても、一言メモだけ保存できます。</p>
      </div>
      <form id="note-form" class="stack-form">
        <label class="field"><span>本 *</span><select name="book_id" required><option value="">本を選ぶ</option>${options}</select></label>
        <label class="field"><span>ページ</span><input name="page" placeholder="p.45 / 45頁"></label>
        <label class="field"><span>抜き書き本文</span><textarea name="quote" rows="5" placeholder="ここに気になった文章をそのまま保存"></textarea></label>
        <label class="field"><span>一言メモ</span><textarea name="comment" rows="3" placeholder="なぜ引っかかったかを一言で"></textarea></label>
        <label class="field"><span>タグ</span><input name="tags" placeholder="言語化, 習慣, 構造化思考"></label>
        <div class="inline-actions"><button class="button" type="submit">採集する</button><a class="button button--ghost" href="${preselectedBookId ? `#/book/${encodeURIComponent(preselectedBookId)}` : '#/library'}">キャンセル</a></div>
      </form>
    </section>
  `;
}

function renderNotesView() {
  const notes = filterNotes();
  const tags = getAllNoteTags();
  return `
    <section class="panel">
      <div class="panel__header"><p class="eyebrow">notes</p><h1>抜き書き一覧</h1><p>本を横断して、言葉を探せます。タグやキーワードで振り返りやすくしています。</p></div>
      <div class="filter-grid"><label class="field"><span>キーワード</span><input id="notes-query" type="search" value="${escapeHtml(uiState.notesQuery)}" placeholder="本文・一言メモ・書名・著者"></label><label class="field"><span>タグ</span><select id="notes-tag"><option value="all">すべて</option>${tags.map((tag) => `<option value="${escapeHtml(tag)}" ${uiState.notesTag === tag ? 'selected' : ''}>${escapeHtml(tag)}</option>`).join('')}</select></label></div>
      <div class="inline-actions"><button class="button button--ghost" id="clear-note-filters" type="button">絞り込みを解除</button><span class="muted">${notes.length}件表示中</span></div>
    </section>
    <section class="note-list">
      ${notes.length ? notes.map((note) => `
        <article class="note-card note-card--wide">
          <div class="note-card__top"><a href="#/book/${encodeURIComponent(note.bookId)}">${escapeHtml(note.bookTitle)}</a><span>${escapeHtml(note.created_at || '')}</span></div>
          <p class="note-book-author">${escapeHtml(note.bookAuthor || '')}${note.page ? ` ・ ${escapeHtml(note.page)}` : ''}</p>
          ${note.quote ? `<blockquote>${escapeHtml(note.quote)}</blockquote>` : ''}
          ${note.comment ? `<p class="note-comment">${escapeHtml(note.comment)}</p>` : ''}
          ${(note.tags || []).length ? `<div class="tag-row">${note.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
        </article>
      `).join('') : `<div class="empty-state"><p>条件に合う抜き書きはありません。</p></div>`}
    </section>
  `;
}

function renderSettingsView() {
  const counts = summaryCounts();
  return `
    <section class="panel">
      <div class="panel__header"><p class="eyebrow">backup / restore</p><h1>データを守る</h1><p>このアプリのデータは、この端末のブラウザ内に保存しています。機種変更やブラウザ初期化に備えて、定期的にバックアップしてください。</p></div>
      <div class="summary-grid summary-grid--small"><article class="summary-card"><span class="summary-card__number">${counts.total}</span><span class="summary-card__label">本</span></article><article class="summary-card"><span class="summary-card__number">${counts.notes}</span><span class="summary-card__label">抜き書き</span></article></div>
      <div class="panel stack-panel"><h2>バックアップを書き出す</h2><p>JSONファイルとして保存します。スマホの「ファイル」やクラウド保存へ退避してください。</p><button class="button" id="export-json" type="button">バックアップを書き出す</button></div>
      <div class="panel stack-panel"><h2>バックアップを読み込む</h2><p>rev6/rev7のバックアップJSONや sample_books.json も読み込めます。現在の端末データは上書きされます。</p><input id="import-json" type="file" accept="application/json,.json"><button class="button button--ghost" id="import-seed" type="button">初期サンプルへ戻す</button></div>
      <div class="panel stack-panel panel--soft"><h2>いまの保存先</h2><p>ブラウザ内ローカル保存（localStorage）です。アプリを削除したりブラウザデータを消すと失われる可能性があるため、エクスポートを定期実施してください。</p></div>
    </section>
  `;
}

function renderLayout(content, active) {
  return `
    <div class="shell">
      <header class="app-header"><div><a class="brand" href="#/library">電子書斎 rev8</a><p class="brand-sub">本棚写真・メモ・AI出力から仮置きできる電子書斎</p></div></header>
      <main class="content-area">${content}</main>
      <nav class="bottom-nav"><a class="nav-link ${active === 'library' ? 'is-active' : ''}" href="#/library">本棚</a><a class="nav-link ${active === 'bulk' ? 'is-active' : ''}" href="#/bulk">AI登録</a><a class="nav-link ${active === 'notes' ? 'is-active' : ''}" href="#/notes">抜き書き</a><a class="nav-link ${active === 'new-note' ? 'is-active' : ''}" href="#/note/new">採集</a><a class="nav-link ${active === 'settings' ? 'is-active' : ''}" href="#/settings">保存</a></nav>
    </div>
  `;
}

function renderApp() {
  const app = document.getElementById('app');
  const route = parseHash();
  let active = 'library';
  let content = '';

  if (route.path === '/library') {
    active = 'library';
    content = renderLibraryView();
  } else if (route.path === '/bulk') {
    active = 'bulk';
    content = renderBulkImportView();
  } else if (route.path === '/book/new') {
    active = 'library';
    content = renderBookForm(null);
  } else if (route.segments[0] === 'book' && route.segments[1] === 'edit' && route.segments[2]) {
    active = 'library';
    content = renderBookForm(getBookById(route.segments[2]));
  } else if (route.segments[0] === 'book' && route.segments[1] && route.segments.length === 2) {
    active = 'library';
    content = renderBookDetail(getBookById(route.segments[1]));
  } else if (route.path === '/notes') {
    active = 'notes';
    content = renderNotesView();
  } else if (route.path === '/note/new') {
    active = 'new-note';
    content = renderNoteForm(route.query.get('book') || '');
  } else if (route.path === '/settings') {
    active = 'settings';
    content = renderSettingsView();
  } else {
    navigate('/library');
    return;
  }

  app.innerHTML = renderLayout(content, active);
  bindViewEvents();
}

function renderCoverPreview(form) {
  const preview = document.getElementById('cover-preview');
  const hint = document.getElementById('cover-url-hint');
  if (!preview) return;
  const title = String(form?.elements?.title?.value || '').trim() || '本';
  const url = String(form?.elements?.cover_url?.value || '').trim();
  preview.innerHTML = '';
  preview.className = 'cover-preview';

  if (!url) {
    preview.innerHTML = `<div class="cover cover--s cover--placeholder"><span class="cover-placeholder__initial">${escapeHtml(firstCharForCover(title))}</span><span class="cover-placeholder__label">表紙はあとで</span></div>`;
    if (hint) hint.textContent = '表紙がなくても仮登録できます。あとでISBN取得や画像URLで追加できます。';
    return;
  }

  if (isAmazonProductUrl(url)) {
    preview.innerHTML = `<div class="cover cover--s cover--placeholder"><span class="cover-placeholder__initial">!</span><span class="cover-placeholder__label">商品ページURLです</span></div>`;
    preview.classList.add('cover-preview--warning');
    if (hint) hint.textContent = 'これは画像そのもののURLではないため、表紙として表示できない可能性があります。ISBN取得を試すか、画像URLを貼ってください。';
    return;
  }

  const img = document.createElement('img');
  img.className = 'cover cover--s';
  img.alt = '表紙プレビュー';
  img.src = url;
  img.onerror = () => {
    preview.innerHTML = `<div class="cover cover--s cover--placeholder"><span class="cover-placeholder__initial">?</span><span class="cover-placeholder__label">表示できません</span></div>`;
    if (hint) hint.textContent = 'このURLでは画像を表示できませんでした。画像そのもののURLか確認してください。';
  };
  preview.appendChild(img);
  if (hint) hint.textContent = '表紙プレビューを表示しています。';
}

function setupBookFormEnhancements(bookForm) {
  const isbnButton = document.getElementById('fetch-isbn');
  const isbnStatus = document.getElementById('isbn-status');
  const coverInput = bookForm.elements.cover_url;
  const titleInput = bookForm.elements.title;

  const updatePreview = () => renderCoverPreview(bookForm);
  if (coverInput) coverInput.addEventListener('input', updatePreview);
  if (titleInput) titleInput.addEventListener('input', updatePreview);
  updatePreview();

  if (isbnButton) {
    isbnButton.addEventListener('click', async () => {
      const isbn = normalizeISBN(bookForm.elements.isbn?.value || '');
      const overwrite = document.getElementById('overwrite-fetched')?.checked || false;
      if (isbnStatus) isbnStatus.textContent = 'ISBNから書誌情報を探しています…';
      isbnButton.disabled = true;
      try {
        const data = await fetchOpenBdByISBN(isbn);
        let filled = 0;
        filled += setFormValue(bookForm, 'isbn', data.isbn, true) ? 1 : 0;
        filled += setFormValue(bookForm, 'title', data.title, overwrite) ? 1 : 0;
        filled += setFormValue(bookForm, 'author', data.author, overwrite) ? 1 : 0;
        filled += setFormValue(bookForm, 'publisher', data.publisher, overwrite) ? 1 : 0;
        filled += setFormValue(bookForm, 'release_date', data.release_date, overwrite) ? 1 : 0;
        filled += setFormValue(bookForm, 'cover_url', data.cover_url, overwrite) ? 1 : 0;
        if (bookForm.elements.source) bookForm.elements.source.value = 'openbd';
        renderCoverPreview(bookForm);
        if (isbnStatus) isbnStatus.textContent = filled ? '取得できた項目をフォームに反映しました。' : '取得できましたが、空欄に反映できる項目はありませんでした。必要なら「入力済みも上書き」を使ってください。';
      } catch (error) {
        console.warn(error);
        if (isbnStatus) isbnStatus.textContent = error.message || '書誌情報が見つかりませんでした。タイトルだけで仮登録できます。';
      } finally {
        isbnButton.disabled = false;
      }
    });
  }
}

function bindViewEvents() {
  const libraryQuery = document.getElementById('library-query');
  if (libraryQuery) libraryQuery.addEventListener('input', (event) => { uiState.libraryQuery = event.target.value; renderApp(); });
  const libraryShelf = document.getElementById('library-shelf');
  if (libraryShelf) libraryShelf.addEventListener('change', (event) => { uiState.libraryShelf = event.target.value; renderApp(); });
  const libraryCapture = document.getElementById('library-capture');
  if (libraryCapture) libraryCapture.addEventListener('change', (event) => { uiState.libraryCapture = event.target.value; renderApp(); });
  const libraryOwned = document.getElementById('library-owned');
  if (libraryOwned) libraryOwned.addEventListener('change', (event) => { uiState.libraryOwned = event.target.value; renderApp(); });
  const libraryTodo = document.getElementById('library-todo');
  if (libraryTodo) libraryTodo.addEventListener('change', (event) => { uiState.libraryTodo = event.target.value; renderApp(); });
  const clearLibrary = document.getElementById('clear-library-filters');
  if (clearLibrary) clearLibrary.addEventListener('click', () => {
    uiState.libraryQuery = '';
    uiState.libraryShelf = 'all';
    uiState.libraryCapture = 'all';
    uiState.libraryOwned = 'all';
    uiState.libraryTodo = 'all';
    renderApp();
  });

  const notesQuery = document.getElementById('notes-query');
  if (notesQuery) notesQuery.addEventListener('input', (event) => { uiState.notesQuery = event.target.value; renderApp(); });
  const notesTag = document.getElementById('notes-tag');
  if (notesTag) notesTag.addEventListener('change', (event) => { uiState.notesTag = event.target.value; renderApp(); });
  const clearNoteFilters = document.getElementById('clear-note-filters');
  if (clearNoteFilters) clearNoteFilters.addEventListener('click', () => { uiState.notesQuery = ''; uiState.notesTag = 'all'; renderApp(); });

  const bulkTsv = document.getElementById('bulk-tsv');
  if (bulkTsv) bulkTsv.addEventListener('input', (event) => { bulkSourceText = event.target.value; });

  const copyPrompt = document.getElementById('copy-ai-prompt');
  if (copyPrompt) {
    copyPrompt.addEventListener('click', async () => {
      const status = document.getElementById('copy-ai-prompt-status');
      try {
        await navigator.clipboard.writeText(aiShelfPrompt);
        if (status) status.textContent = 'プロンプトをコピーしました。';
      } catch (error) {
        const prompt = document.getElementById('ai-prompt');
        if (prompt) {
          prompt.focus();
          prompt.select();
        }
        if (status) status.textContent = 'コピーできない場合は、選択された本文を手動でコピーしてください。';
      }
    });
  }

  const parseBulk = document.getElementById('parse-bulk-tsv');
  if (parseBulk) {
    parseBulk.addEventListener('click', () => {
      bulkSourceText = bulkTsv?.value || '';
      bulkCandidates = parseBulkTsv(bulkSourceText);
      if (!bulkCandidates.length) {
        alert('titleが入った行を読み取れませんでした。列区切りがタブになっているか確認してください。');
      }
      renderApp();
    });
  }

  const clearBulk = document.getElementById('clear-bulk-tsv');
  if (clearBulk) {
    clearBulk.addEventListener('click', () => {
      if (bulkCandidates.length && !confirm('読み取り済みの候補をクリアしますか？')) return;
      bulkCandidates = [];
      bulkSourceText = '';
      bulkOverwriteFetched = false;
      renderApp();
    });
  }

  document.querySelectorAll('.bulk-candidate [data-bulk-field]').forEach((field) => {
    field.addEventListener('input', () => updateBulkCandidateFromField(field));
    field.addEventListener('change', () => {
      updateBulkCandidateFromField(field);
      renderApp();
    });
  });

  const bulkOverwrite = document.getElementById('bulk-overwrite-fetched');
  if (bulkOverwrite) bulkOverwrite.addEventListener('change', (event) => { bulkOverwriteFetched = event.target.checked; });

  document.querySelectorAll('.bulk-fetch-isbn').forEach((button) => {
    button.addEventListener('click', async () => {
      syncBulkCandidatesFromDom();
      const index = Number(button.dataset.index);
      const candidate = bulkCandidates[index];
      if (!candidate) return;
      if (!candidate.isbn) {
        candidate.fetchStatus = 'ISBNを入力してから取得してください。';
        renderApp();
        return;
      }

      candidate.fetchStatus = 'ISBNから書誌情報を探しています…';
      renderApp();
      try {
        const data = await fetchOpenBdByISBN(candidate.isbn);
        const filled = fillCandidateFromOpenBd(candidate, data, bulkOverwriteFetched);
        candidate.fetchStatus = filled ? '取得できた項目を候補に反映しました。' : '取得できましたが、空欄に反映できる項目はありませんでした。';
      } catch (error) {
        console.warn(error);
        candidate.fetchStatus = error.message || '取得できませんでした。この候補はそのまま登録できます。';
      }
      renderApp();
    });
  });

  const registerBulk = document.getElementById('register-bulk-candidates');
  if (registerBulk) {
    registerBulk.addEventListener('click', () => {
      syncBulkCandidatesFromDom();
      const selected = bulkCandidates.filter((candidate) => candidate.selected !== false && String(candidate.title || '').trim());
      if (!selected.length) {
        alert('登録する候補にチェックを入れ、タイトルを入力してください。');
        return;
      }

      const duplicateCount = selected.filter((candidate) => duplicateMessagesForCandidate(candidate, bulkCandidates.indexOf(candidate)).length > 0).length;
      const confirmText = `${selected.length}冊を本棚に追加します。${duplicateCount ? `\n${duplicateCount}件に重複候補があります。確認済みなら続けてください。` : ''}\n登録後は保存画面からバックアップを書き出してください。`;
      if (!confirm(confirmText)) return;

      const newBooks = selected.map(bookFromBulkCandidate);
      state.books = [...newBooks, ...state.books].map(migrateBook);
      saveState(state);
      bulkCandidates = [];
      bulkSourceText = '';
      bulkOverwriteFetched = false;
      uiState.libraryTodo = 'unorganized';
      alert(`${newBooks.length}冊を追加しました。次に「保存」からバックアップを書き出してください。`);
      navigate('/library');
    });
  }

  const bookForm = document.getElementById('book-form');
  if (bookForm) {
    setupBookFormEnhancements(bookForm);
    bookForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const formData = new FormData(bookForm);
      const bookId = formData.get('book_id');
      const isEdit = Boolean(bookId);
      const target = isEdit ? getBookById(bookId) : { id: generateId('book'), added_at: todayString(), source: 'mobile', reading_notes: [] };
      if (!target) {
        alert('編集対象の本が見つかりませんでした。');
        return;
      }
      target.title = String(formData.get('title') || '').trim();
      if (!target.title) {
        alert('タイトルを入力してください。');
        return;
      }
      target.author = String(formData.get('author') || '').trim();
      target.publisher = String(formData.get('publisher') || '').trim();
      target.release_date = String(formData.get('release_date') || '').trim();
      target.shelf = String(formData.get('shelf') || 'wishlist');
      target.priority = String(formData.get('priority') || '中');
      target.capture_status = String(formData.get('capture_status') || 'unstarted');
      target.owned = formData.get('owned') === 'on';
      target.read = formData.get('read') === 'on';
      target.memo = String(formData.get('memo') || '').trim();
      target.tags = parseTags(formData.get('tags'));
      target.isbn = normalizeISBN(formData.get('isbn') || '');
      target.cover_url = String(formData.get('cover_url') || '').trim();
      target.external_url = String(formData.get('external_url') || '').trim();
      target.review = String(formData.get('review') || '').trim();
      target.rating = String(formData.get('rating') || '').trim();
      target.finished_date = String(formData.get('finished_date') || '').trim();
      if (target.read && !target.finished_date) target.finished_date = todayString();
      if (!target.read) target.finished_date = '';
      target.source = String(formData.get('source') || target.source || 'mobile').trim();
      target.reading_notes = Array.isArray(target.reading_notes) ? target.reading_notes : [];
      target.organize_status = isUnorganizedBook(target) ? 'unorganized' : 'organized';
      const migrated = migrateBook(target);
      if (!isEdit) state.books.unshift(migrated); else Object.assign(target, migrated);
      saveState(state);
      navigate(`#/book/${migrated.id}`);
    });
  }

  const noteForm = document.getElementById('note-form');
  if (noteForm) {
    noteForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const formData = new FormData(noteForm);
      const book = getBookById(String(formData.get('book_id') || ''));
      if (!book) { alert('本を選んでください。'); return; }
      const note = migrateNote({
        id: generateId('note'),
        page: String(formData.get('page') || '').trim(),
        quote: String(formData.get('quote') || '').trim(),
        comment: String(formData.get('comment') || '').trim(),
        tags: parseTags(formData.get('tags')),
        created_at: nowString(),
      });
      if (!note.quote && !note.comment) { alert('抜き書き本文か一言メモのどちらかを入れてください。'); return; }
      book.reading_notes.unshift(note);
      if (book.capture_status === 'unstarted') book.capture_status = note.quote ? 'in_progress' : 'memo_only';
      else if (book.capture_status === 'memo_only' && note.quote) book.capture_status = 'in_progress';
      saveState(state);
      navigate(`#/book/${book.id}`);
    });
  }

  const exportJson = document.getElementById('export-json');
  if (exportJson) exportJson.addEventListener('click', () => { downloadJson(`denshosai-rev8-backup-${todayString()}.json`, state); });

  const importJson = document.getElementById('import-json');
  if (importJson) {
    importJson.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        let nextState;
        if (Array.isArray(parsed)) nextState = { version: 1, app_version: APP_VERSION, updated_at: nowString(), books: parsed.map(migrateBook) };
        else nextState = { version: parsed.version || 1, app_version: APP_VERSION, updated_at: nowString(), books: Array.isArray(parsed.books) ? parsed.books.map(migrateBook) : [] };
        if (!confirm('現在の端末内データを上書きして読み込みます。続けますか？')) return;
        state = nextState;
        saveState(state);
        alert('読み込みました。');
        navigate('/library');
      } catch (error) {
        console.error(error);
        alert('JSONの読み込みに失敗しました。');
      } finally {
        event.target.value = '';
      }
    });
  }

  const importSeed = document.getElementById('import-seed');
  if (importSeed) {
    importSeed.addEventListener('click', () => {
      if (!confirm('初期サンプルデータへ戻します。現在の端末内データは上書きされます。')) return;
      state = seedState();
      saveState(state);
      navigate('/library');
    });
  }
}

window.addEventListener('hashchange', renderApp);
document.addEventListener('DOMContentLoaded', () => {
  if (!location.hash) navigate('/library');
  renderApp();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./service-worker.js').catch((error) => console.error('service worker registration failed', error));
  }
});
