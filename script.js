/* ============================================================
   Лендинг «Жизнь без объяснительных»
   Отправка заявок: Google Apps Script -> почта + Google Sheet.
   Адрес веб-приложения задаётся в config.js (formEndpoint).
   Серверная часть — apps-script/Code.gs.
   ============================================================ */

document.addEventListener('DOMContentLoaded', function() {

  var CONFIG = window.LANDING_CONFIG || {};
  var ENDPOINT = String(CONFIG.formEndpoint || '').trim();
  var REQUEST_TIMEOUT = 15000;
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function isEmail(v) {
    return EMAIL_RE.test(String(v || '').trim());
  }

  /* ---------- Маска телефона ---------- */

  function mask(el) {
    if (!el) return;
    el.addEventListener('input', function(e) {
      var raw = e.target.value;
      var d = raw.replace(/\D/g, '');
      if (!d) { e.target.value = ''; return; }

      if (/^\s*\+7/.test(raw)) {
        // В поле уже стоит наш префикс «+7» — убираем его из цифр,
        // иначе при посимвольном вводе он попадал в номер.
        if (d.charAt(0) === '7') d = d.slice(1);
      } else if (d.charAt(0) === '7' || d.charAt(0) === '8') {
        // Номер вставили целиком с кодом страны/города: 8…, 7…, +7…
        d = d.slice(1);
      }

      d = d.slice(0, 10);
      if (!d) { e.target.value = '+7 ('; return; }

      var r = '+7';
      if (d.length > 0) r += ' (' + d.slice(0, 3);
      if (d.length >= 3) r += ') ' + d.slice(3, 6);
      if (d.length >= 6) r += '-' + d.slice(6, 8);
      if (d.length >= 8) r += '-' + d.slice(8, 10);
      e.target.value = r;
    });
  }
  mask(document.getElementById('diagPhone'));
  mask(document.getElementById('payPhone'));

  /* ---------- Модальные окна ---------- */

  function openM(id) {
    var el = document.getElementById(id);
    if (el) el.classList.add('open');
  }
  function closeM() {
    document.querySelectorAll('.modal-backdrop').forEach(function(m) {
      m.classList.remove('open');
    });
  }

  document.querySelectorAll('[data-close]').forEach(function(b) {
    b.addEventListener('click', closeM);
  });
  document.querySelectorAll('.modal-backdrop').forEach(function(b) {
    b.addEventListener('click', function(e) { if (e.target === b) closeM(); });
  });

  /* ---------- Переключатель «Телефон / Почта» ---------- */

  function initContactSwitch(formId, phoneFieldId, emailFieldId, onChange) {
    var form = document.getElementById(formId);
    var phoneField = document.getElementById(phoneFieldId);
    var emailField = document.getElementById(emailFieldId);
    if (!form || !phoneField || !emailField) return null;

    var opts = form.querySelectorAll('.contact-opt');
    var method = 'phone';

    function apply(next) {
      method = next === 'email' ? 'email' : 'phone';
      opts.forEach(function(o) {
        var active = o.getAttribute('data-contact') === method;
        o.classList.toggle('is-active', active);
        o.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      phoneField.classList.toggle('hidden', method !== 'phone');
      emailField.classList.toggle('hidden', method !== 'email');
      if (onChange) onChange(method);
    }

    opts.forEach(function(o) {
      o.addEventListener('click', function() {
        apply(o.getAttribute('data-contact'));
      });
    });

    apply('phone');

    return { get: function() { return method; }, set: apply };
  }

  /* ---------- Форма диагностики: элементы и ошибки ---------- */

  var diagForm = document.getElementById('diagForm');
  var diagBtn = document.getElementById('diagSubmitBtn');
  var diagError = document.getElementById('diagError');

  function showError(msg) {
    if (!diagError) { alert(msg); return; }
    diagError.textContent = msg;
    diagError.classList.remove('hidden');
  }
  function clearError() {
    if (!diagError) return;
    diagError.textContent = '';
    diagError.classList.add('hidden');
  }

  var diagContact = initContactSwitch('diagForm', 'diagPhoneField', 'diagEmailField', clearError);
  var payContact = initContactSwitch('payForm', 'payPhoneField', 'payEmailField');

  /* ---------- Открытие модальных окон ---------- */

  document.querySelectorAll('[data-open-diag]').forEach(function(b) {
    b.addEventListener('click', function() {
      document.getElementById('diagFormWrap').classList.remove('hidden');
      document.getElementById('diagSuccess').classList.add('hidden');
      if (diagContact) diagContact.set('phone');
      clearError();
      openM('diagModal');
    });
  });

  document.querySelectorAll('[data-open-pay]').forEach(function(b) {
    b.addEventListener('click', function() {
      document.getElementById('payTariff').value = b.getAttribute('data-open-pay');
      document.getElementById('payFormWrap').classList.remove('hidden');
      document.getElementById('paySuccess').classList.add('hidden');
      document.getElementById('offerCheck').checked = false;
      document.getElementById('paySubmitBtn').disabled = true;
      if (payContact) payContact.set('phone');
      openM('payModal');
    });
  });

  /* ---------- Отправка заявки ---------- */

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  function collectUtm() {
    var out = {};
    try {
      var params = new URLSearchParams(window.location.search);
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function(k) {
        var v = params.get(k);
        if (v) out[k] = v;
      });
    } catch (e) { /* старый браузер — пропускаем */ }
    return out;
  }

  function fetchWithTimeout(url, options) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctrl) options.signal = ctrl.signal;
    var timer = ctrl ? setTimeout(function() { ctrl.abort(); }, REQUEST_TIMEOUT) : null;
    return fetch(url, options).then(function(res) {
      if (timer) clearTimeout(timer);
      return res;
    }, function(err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  /*
   * Отправляет заявку в Apps Script.
   * Возвращает Promise<{ok: boolean, error?: any}>.
   *
   * Content-Type: text/plain — чтобы браузер не делал CORS-preflight,
   * который Apps Script не обрабатывает. Тело всё равно JSON.
   */
  function sendLead(payload) {
    if (!ENDPOINT) {
      console.warn(
        '[Форма] formEndpoint не задан в config.js — заявка НЕ отправлена.\n' +
        'Данные заявки:', payload
      );
      return Promise.resolve({ ok: true, demo: true });
    }

    var body = JSON.stringify(payload);
    var headers = { 'Content-Type': 'text/plain;charset=utf-8' };

    function attempt(mode) {
      var options = { method: 'POST', headers: headers, body: body };
      if (mode) options.mode = mode;
      return fetchWithTimeout(ENDPOINT, options);
    }

    return attempt(null)
      .then(function(res) {
        // Сервер ответил — «слепой» повтор уже не нужен.
        if (!res.ok) {
          throw { httpError: true, status: res.status };
        }
        return res.text().then(function(text) {
          var data = null;
          try { data = JSON.parse(text); } catch (e) { /* ниже проверим */ }
          if (!data || typeof data !== 'object') {
            // Читаемый, но не наш ответ: обычно HTML-страница входа Google
            // (неверный доступ к веб-приложению) или ошибка прокси.
            throw { appError: true, message: 'Неожиданный ответ сервера' };
          }
          if (data.ok === false) {
            throw { appError: true, message: data.error || 'Сервер отклонил заявку' };
          }
          return { ok: true };
        });
      })
      .catch(function(err) {
        if (err && err.httpError) {
          console.error('[Форма] сервер ответил ошибкой HTTP ' + err.status);
          return { ok: false, error: err };
        }
        if (err && err.appError) {
          console.error('[Форма] сервер отклонил заявку: ' + err.message);
          return { ok: false, error: err };
        }

        // Ответ не удалось прочитать (обычно CORS), но запрос мог дойти.
        // Повторяем в режиме no-cors. Дубликат отсечёт сервер по id.
        console.warn('[Форма] ответ не прочитан, повтор без CORS:', err);
        return attempt('no-cors')
          .then(function() { return { ok: true, opaque: true }; })
          .catch(function(err2) {
            console.error('[Форма] отправка не удалась:', err2);
            return { ok: false, error: err2 };
          });
      });
  }

  /* ---------- Отправка формы диагностики ---------- */

  if (diagForm) {
    diagForm.addEventListener('submit', function(e) {
      e.preventDefault();
      clearError();

      var nameEl = document.getElementById('diagName');
      var phoneEl = document.getElementById('diagPhone');
      var emailEl = document.getElementById('diagEmail');
      var method = diagContact ? diagContact.get() : 'phone';

      var n = nameEl.value.trim();
      var p = phoneEl.value.trim();
      var email = emailEl.value.trim();

      if (n.length < 2) {
        showError('Пожалуйста, укажите имя.');
        nameEl.focus();
        return;
      }

      if (method === 'phone') {
        if (p.replace(/\D/g, '').length < 11) {
          showError('Введите номер телефона полностью.');
          phoneEl.focus();
          return;
        }
      } else if (!isEmail(email)) {
        showError('Введите корректный адрес почты, например name@mail.ru.');
        emailEl.focus();
        return;
      }

      var honey = document.getElementById('diagExtra');
      var payload = {
        id: uuid(),
        name: n,
        contact: method,
        phone: method === 'phone' ? p : '',
        email: method === 'email' ? email : '',
        source: 'Диагностика',
        page: window.location.href,
        referrer: document.referrer || '',
        utm: collectUtm(),
        honeypot: honey ? honey.value : ''
      };

      var btnText = diagBtn ? diagBtn.textContent : '';
      if (diagBtn) {
        diagBtn.disabled = true;
        diagBtn.textContent = 'Отправляем…';
      }

      sendLead(payload).then(function(res) {
        if (diagBtn) {
          diagBtn.disabled = false;
          diagBtn.textContent = btnText;
        }

        if (!res.ok) {
          showError('Не удалось отправить заявку. Проверьте интернет и попробуйте ещё раз — или позвоните: +7 (911) 964-19-52.');
          return;
        }

        if (typeof ym === 'function') ym(0, 'reachGoal', 'zayavka');

        diagForm.reset();
        if (diagContact) diagContact.set('phone');
        document.getElementById('diagFormWrap').classList.add('hidden');
        document.getElementById('diagSuccess').classList.remove('hidden');
      });
    });
  }

  /* ---------- Оплата (демо-режим, без реального платежа) ---------- */

  const chk = document.getElementById('offerCheck');
  const payBtn = document.getElementById('paySubmitBtn');
  if (chk && payBtn) {
    chk.addEventListener('change', function() { payBtn.disabled = !chk.checked; });
  }

  var payForm = document.getElementById('payForm');
  if (payForm) {
    payForm.addEventListener('submit', function(e) {
      e.preventDefault();
      const t = document.getElementById('payTariff').value;
      const method = payContact ? payContact.get() : 'phone';
      const p = document.getElementById('payPhone').value.trim();
      const email = document.getElementById('payEmail').value.trim();

      if (method === 'phone') {
        if (p.replace(/\D/g, '').length < 11) {
          alert('Введите номер телефона полностью для чека.');
          return;
        }
      } else if (!isEmail(email)) {
        alert('Введите корректный адрес почты для чека.');
        return;
      }

      if (typeof ym === 'function') ym(0, 'reachGoal', 'oplata');

      const contact = method === 'phone' ? p : email;
      document.getElementById('receiptBox').innerHTML =
        '<strong>ЧЕК НПД № 2026-8491</strong><br>Дата: ' + new Date().toLocaleString('ru-RU') +
        '<br>Услуга: «Жизнь без объяснительных» (' + t + ')<br>Статус: Оплачено (Robokassa) · Чек на ' + contact;
      document.getElementById('payFormWrap').classList.add('hidden');
      document.getElementById('paySuccess').classList.remove('hidden');
    });
  }

  /* ---------- Раздел «Контакты» ---------- */

  function legacyCopy(text) {
    return new Promise(function(resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function() {
        return legacyCopy(text);
      });
    }
    return legacyCopy(text);
  }

  var copyStatus = document.getElementById('copyStatus');

  document.querySelectorAll('[data-copy]').forEach(function(btn) {
    var label = btn.textContent;
    var timer = null;
    btn.addEventListener('click', function() {
      var value = btn.getAttribute('data-copy') || '';
      copyToClipboard(value).then(function() {
        btn.textContent = 'Номер скопирован ✓';
        if (copyStatus) copyStatus.textContent = 'Номер ' + value + ' скопирован в буфер обмена';
      }, function() {
        btn.textContent = 'Не удалось — номер: ' + value;
        if (copyStatus) copyStatus.textContent = 'Не удалось скопировать номер автоматически';
      }).then(function() {
        clearTimeout(timer);
        timer = setTimeout(function() { btn.textContent = label; }, 2500);
      });
    });
  });

  var maxLink = document.getElementById('maxLink');
  var maxUrl = String(CONFIG.maxUrl || '').trim();
  if (maxLink && maxUrl) {
    maxLink.href = maxUrl;
    maxLink.classList.remove('hidden');
  }

  /* ---------- Документы ---------- */

  const docs = {
    offer: { t: 'Договор оферты', b: 'Официальное предложение самозанятой Ивановой Е.С. (ИНН 781045928310) на оказание услуг по программе «Жизнь без объяснительных».' },
    privacy: { t: 'Политика ПДн', b: 'Оператор обрабатывает имя, телефон и/или адрес электронной почты исключительно для связи по заявке и формирования чека НПД через Robokassa.' },
    consent: { t: 'Согласие на обработку ПДн', b: 'Заполняя формы на сайте, пользователь даёт согласие на обработку имени, номера телефона и/или адреса электронной почты для обратной связи.' },
    cookie: { t: 'Политика cookie', b: 'Сайт использует файлы cookie и Яндекс.Метрику для корректной работы и аналитики.' }
  };

  document.querySelectorAll('[data-doc]').forEach(function(b) {
    b.addEventListener('click', function(e) {
      e.preventDefault();
      const k = b.getAttribute('data-doc');
      if (!docs[k]) return;
      document.getElementById('docTitle').textContent = docs[k].t;
      document.getElementById('docBody').textContent = docs[k].b;
      openM('docModal');
    });
  });

  var inlineOfferLink = document.getElementById('inlineOfferLink');
  if (inlineOfferLink) {
    inlineOfferLink.addEventListener('click', function(e) {
      e.preventDefault();
      document.getElementById('docTitle').textContent = docs.offer.t;
      document.getElementById('docBody').textContent = docs.offer.b;
      openM('docModal');
    });
  }

  /* ---------- Cookie ---------- */

  const cb = document.getElementById('cookieBar');
  if (cb) {
    if (localStorage.getItem('cookieAccepted')) cb.classList.add('hidden');
    var accept = document.getElementById('cookieAccept');
    if (accept) {
      accept.addEventListener('click', function() {
        localStorage.setItem('cookieAccepted', '1');
        cb.classList.add('hidden');
      });
    }
  }

});
