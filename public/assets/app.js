/* Agentim kabineti */
(function () {
  const root = document.getElementById('root');
  const $ = (sel, el = document) => el.querySelector(sel);
  const state = { user: null, bots: [], current: null };

  const KEY_HELP = {
    gemini: 'Bepul kalit: <a href="https://aistudio.google.com/apikey" target="_blank">aistudio.google.com/apikey</a> → "Create API key". <a href="/qollanma.html#gemini" target="_blank">Batafsil</a>',
    groq: 'Bepul kalit: <a href="https://console.groq.com/keys" target="_blank">console.groq.com/keys</a> → "Create API Key".',
    openrouter: 'Kalit: <a href="https://openrouter.ai/keys" target="_blank">openrouter.ai/keys</a>. Bepul modellar nomi ":free" bilan tugaydi.',
    custom: 'OpenAI API bilan mos har qanday xizmat: Base URL va kalitni kiriting.',
  };
  const IMG_HELP = {
    pollinations: 'Kalitsiz ishlaydi. Ko\'p odam bir vaqtda ishlatsa, navbat bo\'lishi mumkin; o\'z kalitingizni <a href="https://enter.pollinations.ai" target="_blank">enter.pollinations.ai</a> dan olib qo\'ysangiz tezroq ishlaydi.',
    cloudflare: 'Cloudflare akkauntida Workers AI uchun API token va Account ID kerak. Kuniga bepul limit beriladi.',
    gemini: 'Gemini kaliti ishlatiladi (yuqoridagi AI kaliti yoki shu yerga boshqasi). Bepul tarifda rasm limiti juda kichik bo\'lishi mumkin.',
  };
  const PRESETS = [
    ['🎓 O\'qituvchi', 'Sen tajribali o\'qituvchisan. Mavzularni sodda tilda, misollar bilan tushuntir. Kerak bo\'lsa test savollari tuz va javoblarni tekshir.'],
    ['📝 Hujjat ustasi', 'Sen rasmiy hujjatlar bo\'yicha mutaxassissan: referat, ariza, xat, hisobot, taqdimotlarni O\'zbekiston talablari asosida tayyorlaysan. Avval kerakli ma\'lumotlarni qisqa so\'rab ol.'],
    ['🛍 Sotuv yordamchisi', 'Sen do\'konimizning xushmuomala yordamchisisan. Mijozlarga mahsulotlar haqida ma\'lumot ber, savollariga javob ber va buyurtma qoldirishga yordam ber.'],
    ['💼 Shaxsiy kotib', 'Sen mening shaxsiy kotibimsan. Xatlar, rejalar, eslatmalar va hisobotlar tayyorlashda yordam berasan. Qisqa va aniq yoz.'],
  ];

  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3500); }
  function alertBox(el, type, html) { el.innerHTML = html ? `<div class="alert ${type}">${html}</div>` : ''; }
  function busy(btn, on, label) {
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${label || 'Kuting...'}`; }
    else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
  }
  async function api(path, opts = {}) {
    const res = await fetch(path, { method: opts.body ? 'POST' : 'GET', headers: opts.body ? { 'content-type': 'application/json' } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'same-origin' });
    let data; try { data = await res.json(); } catch { data = { ok: false, error: `Server javobi noto'g'ri (${res.status})` }; }
    if (res.status === 401) { state.user = null; showAuth(); throw new Error(data.error || 'Kirish kerak'); }
    if (!data.ok) throw new Error(data.error || 'Xatolik');
    return data;
  }
  function mount(tplId) { root.innerHTML = ''; root.appendChild(document.getElementById(tplId).content.cloneNode(true)); window.scrollTo(0, 0); }
  function setNav() {
    $('#logoutBtn').classList.toggle('hidden', !state.user);
    $('#navBots').classList.toggle('hidden', !state.user);
  }

  // ---------- Auth ----------
  function showAuth() {
    mount('tpl-auth');
    setNav();
    let mode = 'register';
    const form = $('#authForm');
    const setMode = (m) => {
      mode = m;
      root.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === m));
      root.querySelectorAll('[data-only]').forEach((el) => el.classList.toggle('hidden', el.dataset.only !== m));
      form.password.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    };
    root.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.tab)));
    if (localStorage.getItem('agentim_seen')) setMode('login');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type=submit]');
      busy(btn, true);
      try {
        const d = await api('/api/auth', { body: { action: mode, name: form.name.value, email: form.email.value, password: form.password.value } });
        localStorage.setItem('agentim_seen', '1');
        state.user = d.user;
        await showList(true);
      } catch (err) {
        alertBox($('#authMsg'), 'bad', esc(err.message));
      } finally { busy(btn, false); }
    });
  }

  // ---------- List ----------
  async function showList(maybeNew) {
    mount('tpl-list');
    setNav();
    $('#newBot').addEventListener('click', () => showEdit(null));
    const list = $('#botList');
    list.innerHTML = '<p style="color:var(--muted)">Yuklanmoqda...</p>';
    try {
      const d = await api('/api/bots');
      state.bots = d.bots;
    } catch (e) { list.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    if (!state.bots.length) {
      if (maybeNew || new URLSearchParams(location.search).get('yangi')) return showEdit(null);
      list.outerHTML = `<div class="card empty"><div class="big">🤖</div><h2>Hali agent yo'q</h2><p class="hint">Birinchi agentingizni yarating — 2 daqiqa vaqt oladi.</p><button class="btn big" id="emptyNew">+ Agent yaratish</button></div>`;
      $('#emptyNew').addEventListener('click', () => showEdit(null));
      return;
    }
    list.innerHTML = state.bots.map((b) => {
      const tg = b.tg_username ? `<a href="https://t.me/${esc(b.tg_username)}" target="_blank">@${esc(b.tg_username)}</a>` : '<span>Telegram ulanmagan</span>';
      const pill = !b.active ? '<span class="pill off">O\'chiq</span>' : b.tg_username ? '<span class="pill on">● Ishlayapti</span>' : '<span class="pill warn">Faqat sayt</span>';
      return `<div class="bot-card">
        <div class="name"><span>${esc(b.name)}</span>${pill}</div>
        <div class="meta">${tg} · ${esc((b.apis || []).map((a) => a.name).join(', ') || state.providers?.[b.provider]?.label || b.provider)}</div>
        <div class="stats"><span>💬 <b>${b.stats?.messages || 0}</b> xabar</span><span>👥 <b>${b.stats?.chats || 0}</b> suhbatdosh</span></div>
        <div class="btns"><button class="btn sm" data-chat="${b.id}">Sinab ko'rish</button><button class="btn sm secondary" data-edit="${b.id}">Sozlash</button></div>
      </div>`;
    }).join('');
    list.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => showEdit(state.bots.find((x) => x.id === b.dataset.edit))));
    list.querySelectorAll('[data-chat]').forEach((b) => b.addEventListener('click', () => showChat(state.bots.find((x) => x.id === b.dataset.chat))));
  }

  // ---------- API qatorlari (nomini foydalanuvchi yozadi, xohlagancha qo'shadi) ----------
  function addApiRow(a) {
    const row = document.createElement('div');
    row.className = 'api-row';
    row.dataset.id = a.id || '';
    row.innerHTML = `<input class="i nm" list="apiNames" placeholder="Nomi, masalan Gemini" aria-label="API nomi" spellcheck="false">
      <input class="i k" type="password" autocomplete="off" spellcheck="false" aria-label="API kaliti">
      <button type="button" class="ic up" title="Yuqoriga" aria-label="Yuqoriga">↑</button>
      <button type="button" class="ic del" title="O'chirish" aria-label="O'chirish">×</button>
      <div class="n"></div>`;
    row.querySelector('.nm').value = a.name || '';
    row.querySelector('.k').placeholder = a.key_masked ? `Saqlangan: ${a.key_masked}` : 'API kalitini shu yerga qo\'ying';
    row.querySelector('.up').addEventListener('click', () => { if (row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling); numberApiRows(); });
    row.querySelector('.del').addEventListener('click', () => {
      if ($('#apiRows').children.length === 1) { row.querySelector('.nm').value = ''; row.querySelector('.k').value = ''; row.dataset.id = ''; row.querySelector('.k').placeholder = 'API kalitini shu yerga qo\'ying'; return; }
      row.remove(); numberApiRows();
    });
    row.dataset.label = a.label && a.label !== a.name ? a.label : '';
    $('#apiRows').appendChild(row);
    numberApiRows();
  }
  function renderApiRows(list) { $('#apiRows').innerHTML = ''; list.forEach(addApiRow); }
  function numberApiRows() {
    [...$('#apiRows').children].forEach((r, i) => {
      r.querySelector('.n').textContent = (i === 0 ? '1 — asosiy' : `${i + 1} — zaxira`) + (r.dataset.label ? ` · ${r.dataset.label}` : '');
      r.querySelector('.up').disabled = i === 0;
    });
    $('#addApi').disabled = $('#apiRows').children.length >= 10;
  }
  function readApiRows() {
    return [...$('#apiRows').children].map((r) => ({ id: r.dataset.id || undefined, name: r.querySelector('.nm').value.trim(), key: r.querySelector('.k').value.trim() }))
      .filter((a) => a.name || a.key);
  }

  // ---------- Shaxsiy profil (Telegram Business) holati ----------
  function renderBizStatus(bot) {
    const box = $('#bizStatus');
    if (!box) return;
    $('#bizBotName').textContent = bot?.tg_username ? `@${bot.tg_username}` : '@botingiz';
    const b = bot?.business;
    if (!bot) { box.innerHTML = ''; return; }
    if (!b?.owner) { box.innerHTML = '<div class="alert warn">Hali profilingizga ulanmagan. Pastdagi qadamlarni bajaring.</div>'; return; }
    const who = `${esc(b.owner.name || '')}${b.owner.username ? ` (@${esc(b.owner.username)})` : ''}`;
    box.innerHTML = (b.connected
      ? `<div class="alert ok">Ulangan: <b>${who}</b>${b.can_reply ? '' : '<br>⚠️ Telegram\'da "Xabarlarga javob berish" ruxsati o\'chiq: bot faqat o\'qiydi.'}</div>`
      : `<div class="alert warn">${who} profilida bot o'chirilgan yoki uzilgan.</div>`)
      + '<button type="button" class="btn sm secondary" id="bizReset">Profildan ajratish</button>';
    $('#bizReset').onclick = async () => {
      if (!confirm('Bot shaxsiy profilingizdan ajratiladi. Keyin boshqa profilni ulash mumkin bo\'ladi. Davom etasizmi?')) return;
      try { const d = await api('/api/bots', { body: { action: 'business_reset', id: bot.id } }); state.current = d.bot; renderBizStatus(d.bot); toast('Ajratildi. Telegram sozlamalaridan ham olib tashlang.'); }
      catch (e) { toast(e.message); }
    };
  }

  // ---------- Edit ----------
  function fillForm(form, bot) {
    const ds = bot?.doc_settings || { font: 'Times New Roman', font_size: 14, line_spacing: 1.5, margins_cm: { top: 2, bottom: 2, left: 3, right: 1.5 }, align: 'justify', first_line_indent_cm: 1.25, page_numbers: true, page_number_position: 'bottom-center', title_page: false };
    form.name.value = bot?.name || 'Mening agentim';
    renderApiRows(bot?.apis?.length ? bot.apis : [{ name: 'Gemini' }]);
    form.system_prompt.value = bot?.system_prompt || '';
    form.welcome.value = bot?.welcome || '';
    form.allowed_users.value = bot?.allowed_users || '';
    form.active.checked = bot ? bot.active : true;
    form.business_enabled.checked = bot ? bot.business?.enabled !== false : true;
    form.away_minutes.value = bot?.business?.away_minutes ?? 5;
    renderBizStatus(bot);
    if (![...form.ds_font.options].some((o) => o.value === ds.font)) form.ds_font.add(new Option(ds.font, ds.font));
    form.ds_font.value = ds.font;
    form.ds_font_size.value = ds.font_size;
    form.ds_line_spacing.value = String(ds.line_spacing);
    form.ds_align.value = ds.align;
    form.ds_m_top.value = ds.margins_cm.top; form.ds_m_bottom.value = ds.margins_cm.bottom; form.ds_m_left.value = ds.margins_cm.left; form.ds_m_right.value = ds.margins_cm.right;
    form.ds_indent.value = ds.first_line_indent_cm;
    form.ds_pn_pos.value = ds.page_number_position;
    form.ds_page_numbers.checked = ds.page_numbers !== false;
    form.ds_title_page.checked = Boolean(ds.title_page);
    form.image_provider.value = bot?.image_provider || 'pollinations';
    form.cf_account.value = bot?.image_config?.account_id || '';
    if (bot) {
      form.tg_token.placeholder = bot.has_tg_token ? `Saqlangan: ${bot.tg_token_masked} (o'zgartirish uchun yangisini yozing)` : '123456789:AAH...';
      form.image_key.placeholder = bot.image_key_masked ? `Saqlangan: ${bot.image_key_masked}` : '';
    }
  }

  function syncProvider(form) {
    const ip = form.image_provider.value;
    $('#imgHelp').innerHTML = IMG_HELP[ip] || '';
    $('#cfBox').classList.toggle('hidden', ip !== 'cloudflare');
    $('#imgKeyOpt').textContent = ip === 'cloudflare' ? '(kerak)' : '(ixtiyoriy)';
  }

  function showEdit(bot) {
    state.current = bot;
    mount('tpl-edit');
    setNav();
    const form = $('#botForm');
    $('#editTitle').textContent = bot ? `${bot.name}` : 'Yangi agent';
    $('#backBtn').addEventListener('click', () => showList());
    fillForm(form, bot);
    syncProvider(form);
    $('#addApi').addEventListener('click', () => {
      if ($('#apiRows').children.length >= 10) return;
      addApiRow({});
      $('#apiRows').lastElementChild.querySelector('.nm').focus();
    });
    form.image_provider.addEventListener('change', () => syncProvider(form));
    $('#presets').innerHTML = PRESETS.map((p, i) => `<button type="button" class="chip" data-p="${i}">${esc(p[0])}</button>`).join('');
    $('#presets').querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { form.system_prompt.value = PRESETS[Number(b.dataset.p)][1]; }));
    if (bot) { $('#saveBtn').textContent = 'Saqlash'; showAfterSave(bot); }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#saveBtn');
      busy(btn, true, 'Tekshirilmoqda...');
      alertBox($('#saveMsg'), '', '');
      const body = {
        action: 'save',
        id: state.current?.id,
        name: form.name.value,
        tg_token: form.tg_token.value.trim(),
        apis: readApiRows(),
        system_prompt: form.system_prompt.value,
        welcome: form.welcome.value,
        allowed_users: form.allowed_users.value,
        active: form.active.checked,
        business_enabled: form.business_enabled.checked,
        away_minutes: Number(form.away_minutes.value || 0),
        image_provider: form.image_provider.value,
        image_key: form.image_key.value.trim(),
        image_config: { account_id: form.cf_account.value.trim() },
        doc_settings: {
          font: form.ds_font.value, font_size: Number(form.ds_font_size.value), line_spacing: Number(form.ds_line_spacing.value), align: form.ds_align.value,
          margins_cm: { top: Number(form.ds_m_top.value), bottom: Number(form.ds_m_bottom.value), left: Number(form.ds_m_left.value), right: Number(form.ds_m_right.value) },
          first_line_indent_cm: Number(form.ds_indent.value), page_numbers: form.ds_page_numbers.checked, page_number_position: form.ds_pn_pos.value, title_page: form.ds_title_page.checked,
        },
      };
      try {
        const d = await api('/api/bots', { body });
        const isNew = !state.current;
        state.current = d.bot;
        fillForm(form, d.bot);
        form.tg_token.value = ''; form.image_key.value = '';
        $('#editTitle').textContent = d.bot.name;
        $('#saveBtn').textContent = 'Saqlash';
        const tgLine = d.bot.tg_username
          ? `Telegram'da oching: <a href="https://t.me/${esc(d.bot.tg_username)}" target="_blank"><b>@${esc(d.bot.tg_username)}</b></a> va /start bosing.`
          : 'Telegram token qo\'yilmagan, agent hozircha faqat saytdagi chatda ishlaydi.';
        alertBox($('#saveMsg'), 'ok', `✅ ${isNew ? 'Agent yaratildi va ishga tushdi!' : 'Saqlandi.'} AI: <b>${esc((d.bot.apis || []).map((a) => `${a.name} (${a.model || a.label})`).join(' → '))}</b>.<br>${tgLine}`);
        showAfterSave(d.bot);
      } catch (err) {
        alertBox($('#saveMsg'), 'bad', esc(err.message));
      } finally { busy(btn, false); }
    });
  }

  function showAfterSave(bot) {
    $('#afterSave').classList.remove('hidden');
    loadMcp(bot.id);
    const statusBox = $('#statusBox');
    const check = async () => {
      statusBox.textContent = 'Tekshirilmoqda...';
      try {
        const d = await api('/api/bots', { body: { action: 'status', id: state.current.id } });
        if (d.status === 'no_token') statusBox.innerHTML = 'Telegram token qo\'yilmagan.';
        else if (d.status === 'connected') statusBox.innerHTML = `<span class="pill on">● Telegram'ga ulangan</span>${d.last_error ? `<div class="alert warn">Oxirgi xato: ${esc(d.last_error)}</div>` : ''}${d.pending ? ` Navbatda ${d.pending} ta xabar.` : ''}`;
        else statusBox.innerHTML = '<span class="pill warn">Ulanmagan</span> "Telegram\'ga qayta ulash" tugmasini bosing.';
      } catch (e) { statusBox.textContent = e.message; }
    };
    $('#checkStatus').onclick = check;
    $('#openChat').onclick = () => showChat(state.current);
    $('#reconnect').onclick = async (e) => {
      busy(e.target, true);
      try { await api('/api/bots', { body: { action: 'save', id: state.current.id, reconnect: true } }); toast('Qayta ulandi ✅'); check(); }
      catch (err) { toast(err.message); } finally { busy(e.target, false); }
    };
    $('#clearMem').onclick = async () => {
      if (!confirm('Bu agentning barcha suhbatlar xotirasi o\'chiriladi. Davom etasizmi?')) return;
      try { await api('/api/bots', { body: { action: 'clear_memory', id: state.current.id } }); toast('Xotira tozalandi'); } catch (err) { toast(err.message); }
    };
    $('#deleteBot').onclick = async () => {
      if (!confirm(`"${state.current.name}" agenti butunlay o'chiriladi. Ishonchingiz komilmi?`)) return;
      try { await api('/api/bots', { body: { action: 'delete', id: state.current.id } }); toast('O\'chirildi'); showList(); } catch (err) { toast(err.message); }
    };
    check();
  }

  async function loadMcp(botId) {
    const box = $('#mcpList');
    try {
      const d = await api(`/api/mcp?bot=${encodeURIComponent(botId)}`);
      box.innerHTML = d.servers.length ? d.servers.map((s) => `<div class="mcp-item"><div><b>${esc(s.name)}</b> <span class="pill ${s.enabled ? 'on' : 'off'}">${s.enabled ? `${s.tools_count} ta asbob` : 'o\'chiq'}</span><div class="u">${esc(s.url)}</div></div>
        <div style="display:flex;gap:6px"><button class="btn sm secondary" data-tog="${s.id}" data-en="${s.enabled ? 0 : 1}">${s.enabled ? 'O\'chirish' : 'Yoqish'}</button><button class="btn sm danger" data-del="${s.id}">Olib tashlash</button></div></div>`).join('')
        : '<p class="hint" style="margin:0">Hozircha ulangan xizmat yo\'q.</p>';
      box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Xizmat olib tashlansinmi?')) return;
        await api('/api/mcp', { body: { action: 'delete', bot_id: botId, id: b.dataset.del } }).catch((e) => toast(e.message));
        loadMcp(botId);
      }));
      box.querySelectorAll('[data-tog]').forEach((b) => b.addEventListener('click', async () => {
        await api('/api/mcp', { body: { action: 'toggle', bot_id: botId, id: b.dataset.tog, enabled: b.dataset.en === '1' } }).catch((e) => toast(e.message));
        loadMcp(botId);
      }));
    } catch (e) { box.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
    const form = $('#mcpForm');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type=submit]');
      busy(btn, true, 'Ulanmoqda...');
      try {
        const d = await api('/api/mcp', { body: { action: 'save', bot_id: botId, name: form.name.value, url: form.url.value.trim(), auth_header: form.auth_header.value.trim(), auth_value: form.auth_value.value.trim() } });
        alertBox($('#mcpMsg'), 'ok', `✅ Ulandi. ${d.tools.length} ta asbob topildi: ${d.tools.slice(0, 8).map((t) => esc(t.name)).join(', ')}${d.tools.length > 8 ? '...' : ''}`);
        form.reset(); form.auth_header.value = 'Authorization';
        loadMcp(botId);
      } catch (err) { alertBox($('#mcpMsg'), 'bad', esc(err.message)); } finally { busy(btn, false); }
    };
  }

  // ---------- Chat ----------
  const SUGGEST = ['Sun\'iy intellekt haqida 7 slaydli taqdimot tayyorla', 'Iqtisodiyot fanidan 5 betlik referat yoz, Word formatda', 'Oylik xarajatlar uchun Excel jadval tuz', 'Samarqand Registon maydoni rasmini chiz'];

  function linkify(text) {
    return esc(text).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  }
  function b64ToBlob(b64, mime) {
    const bin = atob(b64); const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }
  function addMsg(role, text, extra = {}) {
    const msgs = $('#msgs');
    const el = document.createElement('div');
    el.className = `msg ${role}`;
    el.innerHTML = linkify(text || '');
    for (const img of extra.images || []) {
      const url = URL.createObjectURL(b64ToBlob(img.data, img.mime));
      el.insertAdjacentHTML('beforeend', `<a href="${url}" download="rasm.${img.mime.split('/')[1] || 'png'}"><img src="${url}" alt="rasm"></a>`);
    }
    for (const f of extra.files || []) {
      const url = URL.createObjectURL(b64ToBlob(f.data, f.mime));
      el.insertAdjacentHTML('beforeend', `<div><a class="file" href="${url}" download="${esc(f.name)}">📥 ${esc(f.name)}</a></div>`);
    }
    msgs.appendChild(el);
    msgs.scrollTop = msgs.scrollHeight;
    return el;
  }

  async function showChat(bot) {
    state.current = bot;
    mount('tpl-chat');
    setNav();
    $('#chatName').textContent = bot.name;
    $('#chatBack').onclick = () => showList();
    const pending = [];
    const chips = $('#chips');
    const renderChips = () => {
      chips.innerHTML = pending.map((f, i) => `<button class="chip" data-i="${i}" title="Olib tashlash">📎 ${esc(f.name)} ✕</button>`).join('');
      chips.querySelectorAll('[data-i]').forEach((c) => c.addEventListener('click', () => { pending.splice(Number(c.dataset.i), 1); renderChips(); }));
    };
    $('#fileInput').addEventListener('change', async (e) => {
      for (const file of e.target.files) {
        if (file.size > 3 * 1024 * 1024) { toast(`${file.name}: saytda 3 MB gacha fayl yuborish mumkin (Telegram'da 20 MB)`); continue; }
        const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(file); });
        pending.push({ name: file.name, mime: file.type, data });
      }
      e.target.value = '';
      renderChips();
    });
    $('#chatClear').onclick = async () => {
      try { await api('/api/chat', { body: { action: 'clear', bot_id: bot.id } }); $('#msgs').innerHTML = ''; welcome(); } catch (e) { toast(e.message); }
    };
    const input = $('#msgInput');
    input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 640) { e.preventDefault(); $('#composer').requestSubmit(); } });

    function welcome() {
      const el = addMsg('bot', `Salom! Men ${bot.name}. Savol bering yoki quyidagilardan birini sinab ko'ring:`);
      const s = document.createElement('div');
      s.className = 'suggest';
      s.innerHTML = SUGGEST.map((t) => `<button class="chip">${esc(t)}</button>`).join('');
      s.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { input.value = c.textContent; $('#composer').requestSubmit(); }));
      el.appendChild(s);
    }
    try {
      const h = await api(`/api/chat?bot=${encodeURIComponent(bot.id)}`);
      if (h.history.length) h.history.forEach((m) => addMsg(m.role === 'assistant' ? 'bot' : 'user', m.content));
      else welcome();
    } catch { welcome(); }

    $('#composer').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text && !pending.length) return;
      const files = pending.splice(0);
      renderChips();
      addMsg('user', [text, ...files.map((f) => `📎 ${f.name}`)].filter(Boolean).join('\n'));
      input.value = ''; input.style.height = 'auto';
      const typing = addMsg('bot typing', 'Yozmoqda... (hujjat tayyorlash 1-2 daqiqa olishi mumkin)');
      const btn = $('#sendBtn');
      btn.disabled = true;
      try {
        const d = await api('/api/chat', { body: { bot_id: bot.id, message: text, files } });
        typing.remove();
        addMsg('bot', d.text, { files: d.files, images: d.images });
      } catch (err) {
        typing.remove();
        addMsg('bot', `⚠️ ${err.message}`);
      } finally { btn.disabled = false; input.focus(); }
    });
  }

  // ---------- Start ----------
  $('#logoutBtn').addEventListener('click', async () => { await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"logout"}' }); state.user = null; showAuth(); });
  $('#navBots').addEventListener('click', (e) => { e.preventDefault(); showList(); });
  fetch('/api/auth').then((r) => r.json()).then(async (d) => {
    state.user = d.user;
    try { const b = d.user ? await api('/api/bots') : null; if (b) state.providers = b.providers; } catch {}
    if (d.user) showList(); else showAuth();
  }).catch(() => { root.innerHTML = '<div class="alert bad">Server bilan aloqa yo\'q. Sahifani yangilang.</div>'; });
})();
