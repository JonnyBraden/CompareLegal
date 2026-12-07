/* Mobile menu for the site header (static pages and the home page).
   The button toggles the nav; Escape, a click outside, choosing a link or tabbing out all close it. */
(function () {
  'use strict';
  var top = document.querySelector('header.top');
  if (!top) return;
  var btn = top.querySelector('.menu-btn'), nav = top.querySelector('.nav');
  if (!btn || !nav) return;
  function set(open) {
    top.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  btn.addEventListener('click', function () {
    var open = !top.classList.contains('open');
    set(open);
    if (open) { var first = nav.querySelector('a, button'); if (first) first.focus(); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && top.classList.contains('open')) { set(false); btn.focus(); }
  });
  nav.addEventListener('click', function (e) { if (e.target.closest('a, button')) set(false); });
  document.addEventListener('click', function (e) {
    if (top.classList.contains('open') && !top.contains(e.target)) set(false);
  });
  top.addEventListener('focusout', function (e) {
    if (top.classList.contains('open') && e.relatedTarget && !top.contains(e.relatedTarget)) set(false);
  });
  var mq = window.matchMedia('(min-width: 901px)');
  var close = function (m) { if (m.matches) set(false); };
  if (mq.addEventListener) mq.addEventListener('change', close); else if (mq.addListener) mq.addListener(close);
})();
