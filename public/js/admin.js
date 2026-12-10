/*
 * Light enhancement for the admin pages. Every form works without this file;
 * it only adds live previews and a "select all" box.
 */
(function () {
  'use strict';

  // ₹ with Indian digit grouping, for the price preview (same rules as the website).
  function formatRupees(text) {
    var raw = String(text || '').replace(/^₹\s*/, '').replace(/,/g, '').replace(/\s+/g, '');
    if (!raw) return 'Ask for price';
    var match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw);
    if (!match) return 'Not a valid price';
    var paise = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0') || 0);
    if (paise <= 0) return 'Leave blank for "Ask for price"';
    if (paise > 100000000) return 'That price is too high';
    var rupees = Math.floor(paise / 100);
    var rest = paise % 100;
    var digits = String(rupees);
    var last3 = digits.slice(-3);
    var head = digits.slice(0, -3);
    var grouped = head ? head.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3 : last3;
    return '₹' + grouped + (rest ? '.' + String(rest).padStart(2, '0') : '');
  }

  // Same phone rules as the server: +91 numbers, 10-digit numbers, a leading 0 for landlines.
  function formatPhone(raw) {
    var text = String(raw || '').trim();
    if (!text) return '';
    var digits = text.replace(/\D/g, '');
    var international;
    if (text.charAt(0) === '+') international = digits;
    else if (digits.length === 10) international = '91' + digits;
    else if (digits.length === 11 && digits.charAt(0) === '0') international = '91' + digits.slice(1);
    else if (digits.length === 12 && digits.slice(0, 2) === '91') international = digits;
    else return 'Not a valid number yet';
    if (international.length < 8 || international.length > 15) return 'Not a valid number yet';
    var mobile = /^91(\d{5})(\d{5})$/.exec(international);
    if (mobile) return 'Will show as +91 ' + mobile[1] + ' ' + mobile[2];
    if (international.indexOf('91') === 0) return 'Will show as +91 ' + international.slice(2);
    return 'Will show as +' + international;
  }

  function bindPreview(inputSelector, outputSelector, format) {
    document.querySelectorAll(inputSelector).forEach(function (input) {
      var field = input.closest('.field');
      var output = field && field.querySelector(outputSelector);
      if (!output) return;
      var update = function () { output.textContent = format(input.value); };
      input.addEventListener('input', update);
      update();
    });
  }

  bindPreview('[data-price-input]', '[data-price-output]', formatRupees);
  bindPreview('[data-phone-input]', '[data-phone-output]', formatPhone);

  document.querySelectorAll('[data-image-input]').forEach(function (input) {
    var image = input.closest('.field').querySelector('[data-image-preview]');
    if (!image) return;
    var update = function () {
      var value = input.value.trim();
      if (/^https:\/\//i.test(value) || /^\/images\//.test(value)) {
        image.src = value;
        image.hidden = false;
      } else {
        image.hidden = true;
        image.removeAttribute('src');
      }
    };
    image.addEventListener('error', function () { image.hidden = true; });
    input.addEventListener('change', update);
    input.addEventListener('blur', update);
    update();
  });

  document.querySelectorAll('[data-select-all]').forEach(function (box) {
    box.addEventListener('change', function () {
      document.querySelectorAll('input[name="ids"]').forEach(function (item) { item.checked = box.checked; });
    });
  });
})();
