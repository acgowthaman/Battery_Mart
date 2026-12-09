/*
 * Battery Mart website: the only client-side JavaScript.
 * Everything on the site works without it. It adds two things:
 *   1. a collapsible menu on phones
 *   2. a local placeholder when a product photo fails to load
 * Loaded in <head> (no inline code, because the site's CSP only allows scripts from its own origin).
 */
(function () {
  'use strict';

  // Lets the stylesheet switch on the collapsible menu only when this script is running.
  document.documentElement.classList.add('js');

  // Broken product photo: swap in the local placeholder once. "error" does not bubble, so listen while capturing.
  document.addEventListener('error', function (event) {
    var img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    var fallback = img.getAttribute('data-fallback');
    if (!fallback || img.getAttribute('data-failed')) return;
    img.setAttribute('data-failed', 'true');
    img.alt = '';
    img.src = fallback;
  }, true);

  document.addEventListener('DOMContentLoaded', function () {
    var button = document.querySelector('[data-menu-button]');
    if (!button) return;
    var nav = document.getElementById(button.getAttribute('aria-controls'));
    var label = button.querySelector('[data-menu-label]');
    var phoneLayout = window.matchMedia('(max-width: 639px)');
    if (!nav) return;

    function setOpen(open, returnFocus) {
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
      nav.classList.toggle('is-open', open);
      if (label) label.textContent = open ? 'Close' : 'Menu';
      if (!open && returnFocus) button.focus();
    }

    button.addEventListener('click', function () {
      setOpen(button.getAttribute('aria-expanded') !== 'true');
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') setOpen(false, true);
    });

    document.addEventListener('click', function (event) {
      if (button.getAttribute('aria-expanded') !== 'true') return;
      if (nav.contains(event.target) || button.contains(event.target)) return;
      setOpen(false);
    });

    // Leaving the phone layout always resets the menu.
    phoneLayout.addEventListener('change', function () { setOpen(false); });
  });
})();
