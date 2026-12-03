// v30 Friends Feed: pure helpers in v3/v30_feed.js. Usage: node v3/tests/v30_feed_tests.js
const F = require('../v30_feed.js');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) pass++; else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } };
const now = new Date(2026, 11, 1, 16, 7).getTime(); // Tue Dec 1 2026, 4:07 PM local
const at = (y, mo, d, h, mi) => new Date(y, mo, d, h, mi).toISOString();

t('postedLabel: under a minute = just now', F.postedLabel(new Date(now - 20e3).toISOString(), now) === 'just now');
t('postedLabel: minutes', F.postedLabel(new Date(now - 12 * 60e3).toISOString(), now) === '12m ago');
t('postedLabel: hours, same day', F.postedLabel(at(2026, 11, 1, 14, 0), now) === '2h ago');
t('postedLabel: yesterday with a time', F.postedLabel(at(2026, 10, 30, 21, 14), now) === 'Yesterday, 9:14 PM', F.postedLabel(at(2026, 10, 30, 21, 14), now));
t('postedLabel: within the week = weekday', F.postedLabel(at(2026, 10, 29, 18, 40), now) === 'Sunday, 6:40 PM', F.postedLabel(at(2026, 10, 29, 18, 40), now));
t('postedLabel: older this year = month day, time', F.postedLabel(at(2026, 10, 3, 18, 40), now) === 'Nov 3, 6:40 PM');
t('postedLabel: another year = month day, year', F.postedLabel(at(2025, 10, 3, 18, 40), now) === 'Nov 3, 2025');
t('postedLabel: 12 AM / 12 PM', F.postedLabel(at(2026, 10, 30, 0, 5), now) === 'Yesterday, 12:05 AM' && F.postedLabel(at(2026, 10, 30, 12, 0), now) === 'Yesterday, 12:00 PM');
t('postedLabel: bad input is empty', F.postedLabel(null, now) === '' && F.postedLabel('nope', now) === '');

t('feedResult: ok page', JSON.stringify(F.feedResult({ data: { ok: true, games: [{ game_id: 'a' }], next_cursor: { posted_at: 'x', id: 'a' } }, error: null })) === '{"ok":true,"games":[{"game_id":"a"}],"next_cursor":{"posted_at":"x","id":"a"}}');
t('feedResult: PGRST202 = unavailable', F.feedResult({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.list_feed_games' } }).unavailable === true);
t('feedResult: 42883 = unavailable', F.feedResult({ data: null, error: { code: '42883', message: 'x' } }).unavailable === true);
t('feedResult: network = retry', F.feedResult({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }).retry === true);
t('feedResult: not_signed_in = terminal', F.feedResult({ data: { ok: false, error: 'not_signed_in' }, error: null }).terminal === true);
t('feedResult: other ok:false = retry', F.feedResult({ data: { ok: false, error: 'internal_error' }, error: null }).retry === true);
t('feedResult: nothing = retry', F.feedResult(null).retry === true);
t('feedProbe: ok / terminal = Feed exists; unavailable = hide; retry = unknown', F.feedProbe({ ok: true }) === true && F.feedProbe({ ok: false, terminal: true }) === true && F.feedProbe({ ok: false, unavailable: true }) === false && F.feedProbe({ ok: false, retry: true }) === null);

const exp = now + 600e3;
t('normUrls: getGamePhotoUrls map {path:url} uses the answer\'s expires_at', JSON.stringify(F.normUrls({ ok: true, urls: { a: 'u1', b: 'u2' }, failed: ['c'], expires_at: exp }, now)) === JSON.stringify([{ path: 'a', url: 'u1', expires_at: exp }, { path: 'b', url: 'u2', expires_at: exp }]));
t('normUrls: createSignedUrls array, errors dropped', JSON.stringify(F.normUrls([{ path: 'a', signedUrl: 'u1', error: null }, { path: 'b', signedUrl: null, error: 'Object not found' }], now)) === JSON.stringify([{ path: 'a', url: 'u1', expires_at: exp }]));
t('normUrls: ok:false = nothing', F.normUrls({ ok: false, error: 'offline' }, now).length === 0 && F.normUrls(null, now).length === 0);

const m = F.mergeGames([{ game_id: 'a' }, { game_id: 'b' }], [{ game_id: 'b' }, { game_id: 'c' }, { game_id: 'c' }]);
t('mergeGames: drops games already shown and repeats', JSON.stringify(m.map((g) => g.game_id)) === '["a","b","c"]');
t('cacheOk: same user, under 24h', F.cacheOk({ uid: 'u', at: now - 3600e3, games: [] }, 'u', now));
t('cacheOk: other user, over 24h or broken = not used', !F.cacheOk({ uid: 'x', at: now, games: [] }, 'u', now) && !F.cacheOk({ uid: 'u', at: now - 25 * 3600e3, games: [] }, 'u', now) && !F.cacheOk({ uid: 'u', at: now }, 'u', now) && !F.cacheOk(null, 'u', now));
t('excerpt: truncated gets an ellipsis once', F.excerpt({ note_excerpt: 'First bust-free round', note_truncated: true }) === 'First bust-free round\u2026' && F.excerpt({ note_excerpt: 'Done.', note_truncated: true }) === 'Done.' && F.excerpt({ note_excerpt: 'All of it', note_truncated: false }) === 'All of it' && F.excerpt({}) === '');
t('limits: page 10, 60s stale, 24h cache', F.PAGE === 10 && F.STALE_MS === 60000 && F.CACHE_MS === 86400000);

t('isMine true: only the JSON boolean true counts (the one mapping; created_by is ignored)', F.isMine({ is_mine: true }) && F.isMine({ is_mine: true, recorder_is_friend: false, via_friend_name: null }) && !F.isMine({ is_mine: 'true' }) && !F.isMine({ created_by: 'me' }));
t('isMine false: everyone else\u2019s game', !F.isMine({ is_mine: false }) && !F.isMine({ is_mine: false, recorder_name: 'Audrey' }));
t('isMine missing: false (v30 rollback; own posts hidden by the server, no "You posted")', !F.isMine({}) && !F.isMine({ recorder_name: 'Rand' }) && !F.isMine(null) && !F.isMine({ is_mine: undefined }) && F.posterWho({ recorder_name: 'Rand' }) === 'Rand' && F.posterWho({}) === 'A friend');
t('posterWho / posterVia: own card is "You posted" with no "with"; a friend keeps their name',
  F.posterWho({ is_mine: true, recorder_name: 'Rand', via_friend_name: 'Zach', recorder_is_friend: false }) === 'You posted' &&
  F.posterVia({ is_mine: true, via_friend_name: 'Zach', recorder_is_friend: false }) === '' &&
  F.posterWho({ is_mine: false, recorder_name: 'Audrey' }) === 'Audrey' &&
  F.posterVia({ is_mine: false, recorder_is_friend: false, via_friend_name: 'Zach' }) === 'Zach' &&
  F.posterVia({ is_mine: false, recorder_is_friend: true, via_friend_name: 'Zach' }) === '' &&
  F.posterWho({ is_mine: false }) === 'A friend');
t('feedResult: next_cursor is passed through as given (paging uses it, never invented)', (() => { const cur = { posted_at: '2026-12-02T01:00:00Z', id: 'bbbbbbbb-0000-4000-8000-000000000007' }; const r = F.feedResult({ data: { ok: true, games: [{ game_id: 'a', is_mine: false }], next_cursor: cur }, error: null }); return r.ok && r.next_cursor === cur && r.next_cursor.posted_at === cur.posted_at && r.next_cursor.id === cur.id && F.feedResult({ data: { ok: true, games: [] }, error: null }).next_cursor === null; })());


console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
