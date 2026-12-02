// v28 gate 3: admin RPC mock layered on mock-social.js (is_admin true only when sessionStorage __admin is '1'; fake stats and list rows). Nothing reaches a real backend.

;(function(){ const mk = window.supabase.createClient; window.supabase.createClient = function(){ const c = mk.apply(this, arguments); const rpc0 = c.rpc;
  const now = Date.now(); const iso = (d) => new Date(now - d * 86400000).toISOString();
  const G = ['flip7','catan','hearts','qwirkle','7wonders','carcassonne'];
  const plays = Array.from({length: 18}, (_, i) => ({ id: 'p' + i, created_at: iso(i % 9), game_key: G[i % G.length], variation_key: 'standard', player_count: 3 + (i % 3), user_id: 'u' + (i % 4), display_name: ['Rand','Audrey','Kit','Zoe'][i % 4], shared_game_id: 'sg' + i }));
  const users = ['Rand','Audrey','Kit','Zoe'].map((n, i) => ({ id: 'u' + i, display_name: n, email: n.toLowerCase() + '@example.com', signed_up_at: iso(i * 5), last_active_at: iso(i), plays_count: 4 + i, friends_count: i }));
  const list = (rows) => ({ ok: true, rows, total: rows.length, limit: 50, offset: 0, has_more: false });
  c.rpc = function(fn, args){ const admin = sessionStorage.getItem('__admin') === '1';
    if (fn === 'get_my_favorites' || (admin && fn === 'get_variation_popularity')) return Promise.resolve({ data: [], error: null });
    if (fn === 'is_admin') return Promise.resolve({ data: admin, error: null });
    if (fn === 'get_admin_stats') { if (!admin) return Promise.resolve({ data: null, error: { code: '42501', message: 'forbidden' } });
      const daily = Array.from({length: 30}, (_, i) => ({ date: new Date(now - (29 - i) * 86400000).toISOString().slice(0, 10), play_count: (i * 7) % 5 }));
      return Promise.resolve({ data: { generated_at: new Date().toISOString(), totals: { total_plays: 18, plays_7d: 12, plays_30d: 18, shared_games_total: 9, shared_games_7d: 4, shared_games_30d: 9, users_total: 4, users_7d: 1, users_30d: 2, friendships_accepted: 3, friendships_pending: 1, groups_total: 2, game_requests_total: 2, game_requests_new: 1, community_variations_total: 1 },
        by_game: G.map((g, i) => ({ game_key: g, play_count: 6 - i, plays_7d: 3, plays_30d: 6 - i, avg_players: 3.5 })), by_variation: G.map((g, i) => ({ game_key: g, variation_key: 'standard', play_count: 6 - i, plays_7d: 2, plays_30d: 6 - i })), daily_plays_30d: daily,
        requests: [{ id: 'rq1', game_name: 'Azul', note: 'Tile scoring', status: 'new', created_at: iso(1), display_name: 'Kit' }, { id: 'rq2', game_name: 'Wingspan', note: '', status: 'done', created_at: iso(6), display_name: 'Zoe' }] }, error: null }); }
    if (/^admin_list_users$/.test(fn)) return Promise.resolve({ data: list(users), error: null });
    if (/^admin_list_(plays|shared_games)$/.test(fn)) return Promise.resolve({ data: list(plays), error: null });
    if (/^admin_list_/.test(fn)) return Promise.resolve({ data: list(plays.slice(0, 6).map((p, i) => Object.assign({}, p, { date: p.created_at.slice(0, 10), play_count: 6 - i, status: 'accepted', name: 'Group ' + i }))), error: null });
    if (fn === 'admin_drilldown' || fn === 'admin_get_shared_game') return Promise.resolve({ data: { ok: true, game: plays[0], participants: users.slice(0, 3) }, error: null });
    return rpc0.apply(this, arguments); }; return c; }; })();
