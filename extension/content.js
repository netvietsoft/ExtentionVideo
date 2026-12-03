// content.js — Inject vào labs.google/fx: điền prompt React-safe vào ô nhập của Flow,
// bấm nút Generate, trả {submitted, error?} cho background.
// Selector đọc từ chrome.storage.local.settings (Options chỉnh được), có fallback tự dò.
//
// Nguyên tắc (rút từ review): KHÔNG query DOM một phát rồi bỏ cuộc (SPA dựng UI chậm
// → poll có deadline); KHÔNG tin giá trị đã set (React có thể revert → verify lại ngay
// trước khi click); KHÔNG bấm nút chỉ vì text chứa từ khóa chung chung ở bất kỳ đâu
// trên trang (dễ trúng "New project"/"play_arrow" của video cũ).

(() => {
  // Guard: file có thể bị inject lần 2 qua chrome.scripting.executeScript (retry của background)
  if (window.__claudeFlowInjected) return;
  window.__claudeFlowInjected = true;

  // Từ khóa mạnh: gần như chắc chắn là nút gửi — được phép match ở phạm vi cả trang.
  // 'submit' KHÔNG nằm đây: Google hay có dialog "Submit feedback" → chỉ cho match gần ô nhập.
  const STRONG_KEYWORDS = ['generate', 'arrow_forward'];
  // Từ khóa yếu: chỉ được match ở phạm vi GẦN ô nhập (trong 4 tầng cha, không chạm body)
  const WEAK_KEYWORDS = ['create', 'tạo', 'send', 'submit', 'run', 'play_arrow', 'spark'];

  const norm = s => (s || '').replace(/\s+/g, ' ').trim();

  function getSettings() {
    return new Promise(resolve => {
      chrome.storage.local.get('settings', ({ settings }) => {
        resolve(Object.assign({ inputSelector: '', submitSelector: '' }, settings || {}));
      });
    });
  }

  // Poll một điều kiện tới khi có kết quả truthy hoặc hết hạn
  function waitFor(fn, timeoutMs, intervalMs = 300) {
    return new Promise(resolve => {
      const t0 = Date.now();
      (function poll() {
        let v = null;
        try { v = fn(); } catch { /* DOM đang thay đổi */ }
        if (v) return resolve(v);
        if (Date.now() - t0 > timeoutMs) return resolve(null);
        setTimeout(poll, intervalMs);
      })();
    });
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 5 || r.height < 5) return false;
    // Rect phải giao với viewport — loại phần tử để ở left:-9999px
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    // checkVisibility bắt được cả opacity:0/visibility ở TỔ TIÊN (computed style tự thân thì không)
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  // Selector do người dùng gõ trong Options — có thể sai cú pháp (querySelector throw).
  // Validate 1 lần ngay đầu fillPrompt để báo lỗi rõ ràng thay vì poll 15s vô ích.
  function invalidSelector(sel) {
    if (!sel) return false;
    try { document.querySelector(sel); return false; } catch { return true; }
  }

  // findInput/findSubmitButton bị waitFor gọi lại mỗi 300ms — chỉ warn 1 lần/selector
  const warnedSelectors = new Set();
  function warnOnce(key, ...args) {
    if (warnedSelectors.has(key)) return;
    warnedSelectors.add(key);
    console.warn(...args);
  }

  function findInput(settings) {
    if (settings.inputSelector) {
      const el = document.querySelector(settings.inputSelector);
      if (el) return el;
      // selector cấu hình sai → vẫn thử fallback, nhưng ghi log để dễ chẩn đoán
      warnOnce('input:' + settings.inputSelector,
        '[Claude→Flow] inputSelector cấu hình không khớp, dùng fallback:', settings.inputSelector);
    }
    const candidates = [
      ...document.querySelectorAll('textarea, div[contenteditable="true"], input[type="text"]')
    ].filter(isVisible);
    if (!candidates.length) return null;
    // Ưu tiên THEO LOẠI: textarea > contenteditable > input — composer của các app AI
    // là textarea/contenteditable; input trần thường là ô search/tiêu đề (đo thật trên
    // Flow: ô search input 332×39 TO HƠN ô prompt contenteditable 254×20, nên không
    // được so diện tích chéo loại). Cùng loại mới lấy phần tử to nhất.
    const rank = el => el.tagName === 'TEXTAREA' ? 2 : (el.isContentEditable ? 1 : 0);
    candidates.sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(b) - rank(a);
      const area = el => { const r = el.getBoundingClientRect(); return r.width * r.height; };
      return area(b) - area(a);
    });
    return candidates[0];
  }

  function setNativeValue(el, value) {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      // React-safe: gán qua native setter của prototype rồi dispatch input,
      // gán el.value trần sẽ bị React (controlled component) ghi đè lại.
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      // Gọi clearEditable TRƯỚC hàm này — ở đây chỉ insert
      el.focus();
      const ok = document.execCommand('insertText', false, value);
      if (!ok) {
        el.innerText = value;
        el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: value }));
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      }
      return true;
    }
    return false;
  }

  // Xóa sạch nội dung editable (dọn text cảnh trước) và trả về "phần dư" —
  // placeholder của Flow ("Bạn muốn tạo gì?") nằm NGAY TRONG innerText kể cả khi
  // có nội dung (đo thật 2026-08-24), không xóa được bằng delete → phải đo làm
  // baseline để verify sau khi điền.
  function clearEditable(el) {
    el.focus();
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    return norm(el.innerText);
  }

  // Verify NGHIÊM: nội dung ô nhập phải khớp prompt vừa điền — không chấp nhận
  // "có gì đó trong ô" (text thừa cảnh trước → gửi trùng), không chấp nhận
  // prefix-khớp-nhưng-đuôi-thừa (insertText append thay vì replace), không chấp
  // nhận bị cắt cụt giữa chừng. Với contenteditable: innerText có thể chứa cả
  // placeholder cố định (`residue` đo từ clearEditable) → khớp = có ĐÚNG 1 lần
  // prompt và phần còn lại đúng bằng residue (hoặc rỗng nếu placeholder tự ẩn).
  function valueMatches(el, value, residue = '') {
    if (!el.isConnected) return false; // node đã bị React remount tháo khỏi DOM
    const want = norm(value);
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const cur = norm(el.value);
      return cur === want || (cur.startsWith(want) && cur.length <= want.length + 10);
    }
    const cur = norm(el.innerText);
    if (!cur.includes(want)) return false;
    const rest = norm(cur.replace(want, ''));
    return rest === '' || rest === residue || Math.abs(rest.length - residue.length) <= 4;
  }

  function buttonText(btn) {
    return [
      btn.innerText || '',
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.value || '',
      // icon Material: tên icon nằm trong <i>/<span> con
      ...[...btn.querySelectorAll('i, span')].map(x => x.textContent || '')
    ].join(' ').toLowerCase();
  }

  function matchesKeywords(btn, keywords) {
    const text = buttonText(btn);
    // Từ khóa ASCII match theo biên từ, coi '_' là ký tự trong từ — để 'create' không
    // trúng 'Recreate' VÀ 'arrow_forward' không trúng icon 'arrow_forward_ios' (chevron
    // điều hướng carousel), 'run' không trúng 'run_circle'.
    // Từ có dấu tiếng Việt giữ substring (biên từ regex không tin được với Unicode).
    return keywords.some(kw =>
      /^[a-z_]+$/.test(kw) ? new RegExp(`(^|[^a-z_])${kw}([^a-z_]|$)`).test(text) : text.includes(kw)
    );
  }

  function findSubmitButton(settings, inputEl) {
    if (settings.submitSelector) {
      const el = document.querySelector(settings.submitSelector);
      if (el) return el;
      warnOnce('submit:' + settings.submitSelector,
        '[Claude→Flow] submitSelector cấu hình không khớp, dùng fallback:', settings.submitSelector);
    }
    const BTN_SEL = 'button, input[type="submit"], [role="button"]';
    // Phạm vi gần ô nhập (4 tầng cha): cho phép cả từ khóa yếu.
    // Dừng TRƯỚC khi chạm body/html — DOM nông sẽ biến "phạm vi gần" thành quét cả
    // trang với từ khóa yếu, tái sinh đúng lỗi bấm nhầm 'create'/'play_arrow'.
    // Trong từng scope: từ khóa MẠNH xét hết trước rồi mới tới YẾU — đo thật trên Flow:
    // thanh composer có nút "add_2 Tạo" đứng TRƯỚC nút "arrow_forward Tạo" trong DOM,
    // nếu trộn chung thì 'tạo' (yếu) trúng nút add trước khi 'arrow_forward' (mạnh) kịp xét.
    let node = inputEl;
    for (let i = 0; i < 4 && node && node.parentElement; i++) {
      node = node.parentElement;
      if (node === document.body || node === document.documentElement) break;
      const btns = [...node.querySelectorAll(BTN_SEL)].filter(isVisible);
      const found = btns.find(b => matchesKeywords(b, STRONG_KEYWORDS)) ||
                    btns.find(b => matchesKeywords(b, WEAK_KEYWORDS));
      if (found) return found;
    }
    // Cả trang: CHỈ từ khóa mạnh — 'create'/'tạo'/'play_arrow' ở body sẽ trúng
    // nút "New project" hay nút play của video cũ.
    const btns = [...document.body.querySelectorAll(BTN_SEL)].filter(isVisible);
    return btns.find(b => matchesKeywords(b, STRONG_KEYWORDS)) || null;
  }

  function isEnabled(btn) {
    return !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
  }

  async function fillPrompt(prompt) {
    if (!/^\/fx\/[^/]+\/tools\/flow/.test(location.pathname)) {
      return { submitted: false, error: 'Tab hiện tại không phải trang Flow (' + location.pathname + '). Mở đúng màn hình tạo video rồi chạy lại.' };
    }

    const settings = await getSettings();

    if (invalidSelector(settings.inputSelector)) {
      return { submitted: false, error: `Selector ô nhập trong Options sai cú pháp: "${settings.inputSelector}" — sửa hoặc xóa trống để dùng tự dò.` };
    }
    if (invalidSelector(settings.submitSelector)) {
      return { submitted: false, error: `Selector nút Generate trong Options sai cú pháp: "${settings.submitSelector}" — sửa hoặc xóa trống để dùng tự dò.` };
    }

    // SPA dựng UI chậm sau document complete → poll tới 15s thay vì query 1 phát
    const inputEl = await waitFor(() => findInput(settings), 15000);
    if (!inputEl) {
      return { submitted: false, error: 'Không tìm thấy ô nhập prompt sau 15s. Kiểm tra đã mở đúng màn hình tạo video của Flow, hoặc cài selector trong Options.' };
    }

    inputEl.focus();
    let residue = '';
    if (inputEl.isContentEditable) residue = clearEditable(inputEl);
    if (!setNativeValue(inputEl, prompt)) {
      return { submitted: false, error: 'Loại ô nhập không hỗ trợ (' + inputEl.tagName + ').' };
    }

    // Chờ React xử lý event rồi VERIFY giá trị thực sự nằm trong ô
    await new Promise(r => setTimeout(r, 400));
    if (!valueMatches(inputEl, prompt, residue)) {
      // React revert → clear + thử lại 1 lần rồi mới chịu thua
      if (inputEl.isContentEditable) residue = clearEditable(inputEl);
      setNativeValue(inputEl, prompt);
      await new Promise(r => setTimeout(r, 400));
      if (!valueMatches(inputEl, prompt, residue)) {
        return { submitted: false, error: 'Điền xong nhưng ô nhập không giữ giá trị (React ghi đè). Cần chốt selector thật trong Options.' };
      }
    }

    // Nút gửi có thể render sau khi input có nội dung → poll tới 8s
    const btn = await waitFor(() => findSubmitButton(settings, inputEl), 8000);
    if (!btn) {
      return { submitted: false, error: 'Đã điền prompt nhưng không tìm thấy nút Generate — bấm tay giúp, và cài submitSelector trong Options.' };
    }

    const enabled = await waitFor(() => isEnabled(btn) ? btn : null, 5000, 200);
    if (!enabled) {
      return { submitted: false, error: 'Nút Generate vẫn bị khóa (disabled) sau 5s — Flow có thể chưa nhận prompt hoặc đang bận.' };
    }

    // Verify LẦN CUỐI ngay trước click: giữa lúc chờ nút, React có thể đã revert ô nhập
    // → click lúc đó sẽ gửi nội dung rỗng/cảnh cũ mà vẫn báo thành công.
    if (!valueMatches(inputEl, prompt, residue)) {
      return { submitted: false, error: 'Ô nhập bị đổi nội dung ngay trước khi bấm Generate (React revert) — không gửi để tránh sai cảnh.' };
    }

    btn.click();
    console.log('[Claude→Flow] ✅ Đã gửi prompt:', prompt.slice(0, 80));
    return { submitted: true };
  }

  // ===== API cho background =====
  // Chế độ TRUSTED (chính, qua chrome.debugger): content script chỉ TRINH SÁT —
  // tìm element, đo tọa độ, verify — còn background gõ/click bằng CDP Input (trusted).
  // Lý do: composer của Flow check isTrusted, mọi event synthetic (execCommand, paste,
  // InputEvent) đều bị bỏ qua — đo thật 2026-08-24. fillPrompt giữ làm fallback synthetic.

  const api = {
    async fillPrompt(request) {
      return fillPrompt(request.prompt);
    },

    // Tìm composer, cuộn vào giữa màn hình, trả tọa độ tâm để background click trusted.
    // Kèm tọa độ nút "Xoá câu lệnh" của Flow (nếu có text cũ) — clear bằng nút của app
    // an toàn tuyệt đối; Ctrl+A + Delete trusted trên composer có text từng làm CRASH
    // React app của Flow ("Application error: client-side exception", đo 2026-08-24).
    async locateComposer() {
      const settings = await getSettings();
      if (invalidSelector(settings.inputSelector)) {
        return { ok: false, error: `Selector ô nhập trong Options sai cú pháp: "${settings.inputSelector}"` };
      }
      if (!/^\/fx\/[^/]+\/tools\/flow/.test(location.pathname)) {
        return { ok: false, error: 'Tab hiện tại không phải trang Flow (' + location.pathname + ')' };
      }
      // Trang có thể đang ở màn hình crash của Next.js → báo rõ để background reload tab
      if (/Application error: a client-side exception/i.test(document.body.innerText || '')) {
        return { ok: false, error: 'PAGE_CRASHED' };
      }
      const el = await waitFor(() => findInput(settings), 15000);
      if (!el) return { ok: false, error: 'Không tìm thấy ô nhập prompt sau 15s. Mở đúng màn hình tạo video (đóng panel Tác nhân nếu đang mở).' };
      el.scrollIntoView({ block: 'center' });
      await new Promise(r => setTimeout(r, 200));
      const r = el.getBoundingClientRect();
      const clearBtn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('Xoá câu lệnh'));
      let clearRect = null;
      if (clearBtn && isVisible(clearBtn)) {
        const cr = clearBtn.getBoundingClientRect();
        clearRect = { x: cr.x + cr.width / 2, y: cr.y + cr.height / 2 };
      }
      return {
        ok: true,
        rect: { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 15) },
        editable: !!el.isContentEditable,
        clearRect
      };
    },

    // Kiểm tra focus có thật sự nằm trong composer chưa (sau click trusted của background)
    async focusCheck() {
      const settings = await getSettings();
      const el = findInput(settings);
      if (!el) return { ok: false, focused: false };
      const ae = document.activeElement;
      return { ok: true, focused: !!ae && (ae === el || el.contains(ae)) };
    },

    // Đo "phần dư" (placeholder) sau khi background đã clear bằng phím trusted
    async measureResidue() {
      const settings = await getSettings();
      const el = findInput(settings);
      if (!el) return { ok: false, residue: '' };
      return { ok: true, residue: norm(el.isContentEditable ? el.innerText : el.value) };
    },

    async verifyComposer(request) {
      const settings = await getSettings();
      const el = findInput(settings);
      if (!el) return { ok: false, error: 'Mất composer sau khi điền' };
      return { ok: valueMatches(el, request.prompt, request.residue || '') };
    },

    // Tìm nút Generate, chờ enabled, verify composer lần cuối, trả tọa độ để click trusted
    async locateSubmit(request) {
      const settings = await getSettings();
      if (invalidSelector(settings.submitSelector)) {
        return { ok: false, error: `Selector nút Generate trong Options sai cú pháp: "${settings.submitSelector}"` };
      }
      const inputEl = findInput(settings);
      const btn = await waitFor(() => findSubmitButton(settings, inputEl || document.body), 8000);
      if (!btn) return { ok: false, error: 'Không tìm thấy nút Generate — cài submitSelector trong Options.' };
      const enabled = await waitFor(() => isEnabled(btn) ? btn : null, 8000, 250);
      if (!enabled) return { ok: false, error: 'Nút Generate vẫn bị khóa (disabled) sau 8s — kiểm tra model/chế độ Video đã chọn chưa, còn tín dụng không.' };
      if (inputEl && !valueMatches(inputEl, request.prompt, request.residue || '')) {
        return { ok: false, error: 'Composer bị đổi nội dung ngay trước khi bấm — không gửi để tránh sai cảnh.' };
      }
      btn.scrollIntoView({ block: 'center' });
      await new Promise(r => setTimeout(r, 200));
      const r = btn.getBoundingClientRect();
      return { ok: true, rect: { x: r.x + r.width / 2, y: r.y + r.height / 2 } };
    },

    // Trạng thái composer sau click (Flow thường xóa composer khi đã nhận lệnh)
    async composerStatus() {
      const settings = await getSettings();
      const el = findInput(settings);
      return { ok: true, text: el ? norm(el.isContentEditable ? el.innerText : el.value).slice(0, 150) : null };
    }
  };

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    const handler = api[request.action];
    if (!handler) return false;
    handler(request)
      .then(sendResponse)
      .catch(e => sendResponse({ ok: false, submitted: false, error: e.message }));
    return true; // async
  });
})();
