import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { searchAbilities } from '../src/index.js';

const make = (id, displayName, tagline, tags = [], extra = {}) => ({
  id,
  type: 'skill',
  source: { repo: 'acme/tools' },
  storefront: { displayName, tagline, category: 'everyday', tags, highlights: [], plainSummary: '', ...extra },
});
const items = [
  make('mail-helper', 'Mail Helper', 'Sorts email into folders.'),
  make('pdf-to-markdown-pack', 'PDF to Markdown Pack', 'Converts long PDFs into clean Markdown.', ['pdf']),
  make('clip-cutter', 'Clip Cutter', 'Edit video clips quickly.', ['video']),
  make('video-notes', 'Video Notes', 'Takes notes.', [], { plainSummary: 'You can edit them later.' }),
];
const ids = (q) => searchAbilities(items, q).map((i) => i.id);

describe('searchAbilities', () => {
  it('matches phrases whose words are not adjacent', () => {
    assert.deepEqual(ids('pdf converter'), ['pdf-to-markdown-pack']);
    assert.deepEqual(ids('help me convert a PDF to markdown'), ['pdf-to-markdown-pack']);
  });

  it('ignores word endings and ranks stronger fields first', () => {
    assert.deepEqual(ids('video editing').sort(), ['clip-cutter', 'video-notes']);
    assert.equal(ids('video notes')[0], 'video-notes');
  });

  it('returns the closest items when no item has every word', () => {
    assert.deepEqual(ids('pdf spreadsheet'), ['pdf-to-markdown-pack']);
  });

  it('does not match short words inside other words', () => {
    assert.deepEqual(ids('ai'), []);
  });

  it('keeps ids, empty queries, and no-match queries predictable', () => {
    assert.equal(ids('clip-cutter')[0], 'clip-cutter');
    assert.equal(ids('  ').length, items.length);
    assert.deepEqual(ids('zzzqqq'), []);
    assert.deepEqual(ids('***'), []);
  });

  it('finds everyday synonyms and ranks the typed word first', () => {
    const catalog = [
      make('drive-plugin', 'Drive Plugin', 'Works with your Slides and Sheets.'),
      make('inbox-sorter', 'Inbox Sorter', 'Tidies your inbox.'),
      make('email-writer', 'Email Writer', 'Drafts replies.'),
      make('adapter-kit', 'Adapter Kit', 'Connects marketplaces.'),
    ];
    const find = (q) => searchAbilities(catalog, q).map((i) => i.id);
    for (const q of ['presentation', 'presentations', 'PowerPoint', 'pitch deck', 'excel']) {
      assert.deepEqual(find(q), ['drive-plugin'], q);
    }
    assert.deepEqual(find('email'), ['email-writer', 'inbox-sorter']);
    assert.deepEqual(find('crm'), []);
  });

  it('searches caller-supplied extra text', () => {
    const found = searchAbilities(items, 'anthropic', { getExtraText: (i) => (i.id === 'mail-helper' ? 'Anthropic' : '') });
    assert.deepEqual(found.map((i) => i.id), ['mail-helper']);
  });
});
