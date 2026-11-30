// the drifting ROWA 2 texture behind /rowa2 and a player's page. loaded straight after the empty
// #bgTexture, not deferred, so it is there when the page first paints, the way it was inline.
// band count and word count both come from the viewport, a fixed number leaves
// bare corners on tall screens once the whole thing is rotated
(function () {
  var el = document.getElementById('bgTexture');
  var builtFs, builtSide = 0;

  function build() {
    var w = window.innerWidth;
    var fs = w <= 420 ? 44 : w <= 780 ? 58 : 92;
    var bandH = Math.round(fs * 1.12);

    // a square of the viewport diagonal covers the screen at any rotation.
    // phones fire resize as the address bar slides, and a rebuild restarts every band,
    // so it only happens when the text size steps or the screen outgrows the square
    var diag = Math.hypot(w, window.innerHeight);
    if (fs === builtFs && diag <= builtSide) return;
    var side = Math.ceil(diag * 1.15);
    builtFs = fs;
    builtSide = side;
    var bands = Math.ceil(side / bandH);
    // 4em is a deliberate underestimate of "ROWA 2 " in archivo black, so the
    // repeat count always overshoots the band width rather than leaving a gap
    var word = 'ROWA 2 '.repeat(Math.ceil(side / (fs * 4)) + 2);

    var html = '';
    for (var i = 0; i < bands; i++) {
      html += '<div class="bg-row"><span>' + word + '</span><span>' + word + '</span></div>';
    }

    el.style.width = el.style.height = side + 'px';
    el.style.setProperty('--band-h', bandH + 'px');
    el.style.setProperty('--band-fs', fs + 'px');
    el.innerHTML = html;
    // a step per px of one copy, measured once the font is in so it is the real width
    document.fonts.ready.then(function () {
      el.style.setProperty('--steps', Math.round(el.querySelector('span').offsetWidth));
    });
  }

  build();
  var t;
  window.addEventListener('resize', function () {
    clearTimeout(t);
    t = setTimeout(build, 250);
  });
})();
