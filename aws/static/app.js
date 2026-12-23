/* Movie Magic — AWS Flask Client JS
   Three.js 3D hero reel & curved cinema screen, custom spotlight spark cursor,
   velvet curtain navigation, animated search keycaps, 3D poster tilt/flip,
   infinite scroll, trailer popup, keyboard shortcuts, and atomic seat booking. */

(function () {
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia && window.matchMedia('(pointer: fine) and (hover: hover)').matches;

  // ------------------------------------------------------------------
  // 1. Custom Spotlight Cursor + Film Sparks (disabled on touch)
  // ------------------------------------------------------------------
  if (finePointer && !reducedMotion) {
    const cursorEl = document.getElementById('mm-cursor');
    const sparkCanvas = document.getElementById('mm-sparks');
    if (cursorEl && sparkCanvas) {
      document.body.classList.add('mm-cursor-on');
      const ctx = sparkCanvas.getContext('2d');
      const sparks = [];
      let tx = window.innerWidth / 2, ty = window.innerHeight / 2;
      let cx = tx, cy = ty, lastEmit = 0;
      const resize = () => { sparkCanvas.width = window.innerWidth; sparkCanvas.height = window.innerHeight; };
      resize();
      window.addEventListener('resize', resize);
      window.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch') return;
        tx = e.clientX; ty = e.clientY;
        cursorEl.style.display = 'flex';
        const target = e.target;
        const isTrailer = target.closest && target.closest('[data-cursor="trailer"]');
        const isBook = target.closest && target.closest('[data-cursor="book"]');
        cursorEl.className = isTrailer ? 'trailer' : isBook ? 'book' : '';
        cursorEl.textContent = isTrailer ? '▶' : isBook ? '🎟' : '';
        const now = performance.now();
        if (now - lastEmit > 28 && sparks.length < 40) {
          lastEmit = now;
          sparks.push({ x: tx, y: ty, vx: (Math.random() - 0.5) * 1.4, vy: (Math.random() - 0.8) * 1.6, life: 1, c: Math.random() > 0.45 ? '#f02aa6' : '#f4c44e' });
        }
      }, { passive: true });
      const loop = () => {
        cx += (tx - cx) * 0.28; cy += (ty - cy) * 0.28;
        cursorEl.style.transform = `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -50%)`;
        ctx.clearRect(0, 0, sparkCanvas.width, sparkCanvas.height);
        for (let i = sparks.length - 1; i >= 0; i--) {
          const s = sparks[i];
          s.x += s.vx; s.y += s.vy; s.life -= 0.03;
          if (s.life <= 0) { sparks.splice(i, 1); continue; }
          ctx.globalAlpha = s.life; ctx.fillStyle = s.c;
          ctx.beginPath(); ctx.arc(s.x, s.y, 2.5 * s.life, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }
  }

  // ------------------------------------------------------------------
  // 2. Velvet Curtain Navigation
  // ------------------------------------------------------------------
  const curtain = document.getElementById('mm-curtain');
  if (curtain && !reducedMotion) {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-curtain]');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      curtain.classList.add('closed');
      window.setTimeout(() => { window.location.href = a.href; }, 320);
    });
  }

  // ------------------------------------------------------------------
  // 3. Shortcut Help Modal & Global Keyboard Shortcuts
  // ------------------------------------------------------------------
  const shortcutsModal = document.getElementById('shortcuts-modal');
  const trailerModal = document.getElementById('trailer-modal');
  window.openShortcutsModal = () => shortcutsModal && shortcutsModal.classList.add('open');
  window.closeShortcutsModal = () => shortcutsModal && shortcutsModal.classList.remove('open');
  window.closeTrailerModal = () => {
    if (!trailerModal) return;
    trailerModal.classList.remove('open');
    const stage = document.getElementById('trailer-stage');
    if (stage) stage.innerHTML = '';
  };

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const inField = t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
    if (e.key === 'Escape') {
      window.closeShortcutsModal();
      window.closeTrailerModal();
      return;
    }
    if (!inField && e.key === '?') {
      e.preventDefault();
      if (shortcutsModal) shortcutsModal.classList.toggle('open');
    } else if (!inField && e.key === '/') {
      const search = document.getElementById('movie-search');
      if (search) { e.preventDefault(); search.focus(); search.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    }
  });

  // ------------------------------------------------------------------
  // 4. Three.js 3D Hero Film Reel, Tickets, Popcorn & Beams
  // ------------------------------------------------------------------
  const heroWrap = document.getElementById('hero-canvas-wrap');
  if (heroWrap && window.THREE) {
    const THREE = window.THREE;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(heroWrap.clientWidth || window.innerWidth, heroWrap.clientHeight || 520);
    heroWrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, (heroWrap.clientWidth || 1200) / (heroWrap.clientHeight || 520), 0.1, 80);
    camera.position.set(0.5, 0.3, 9.2);

    scene.add(new THREE.HemisphereLight(0xc2b5ff, 0x1b0b24, 1.0));
    const key = new THREE.DirectionalLight(0xffe1a6, 2.0); key.position.set(5, 6, 6); scene.add(key);
    const p1 = new THREE.PointLight(0xf02aa6, 16, 22); p1.position.set(-4, 2, 2.5); scene.add(p1);
    const p2 = new THREE.PointLight(0xf4c44e, 14, 22); p2.position.set(5, -2, 3); scene.add(p2);

    const reelGroup = new THREE.Group();
    reelGroup.position.set(1.8, 0.1, -0.4);
    reelGroup.rotation.set(0.24, -0.5, 0.08);
    scene.add(reelGroup);

    const shape = new THREE.Shape();
    shape.absarc(0, 0, 2.1, 0, Math.PI * 2, false);
    const center = new THREE.Path(); center.absarc(0, 0, 0.35, 0, Math.PI * 2, true); shape.holes.push(center);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const hole = new THREE.Path();
      hole.absarc(Math.cos(a) * 1.18, Math.sin(a) * 1.18, 0.4, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    }
    const flangeGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.09, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03 });
    flangeGeo.center();
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xe6b94c, metalness: 0.85, roughness: 0.25 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x221734, metalness: 0.72, roughness: 0.42 });
    const magentaMat = new THREE.MeshStandardMaterial({ color: 0xf02aa6, emissive: 0xb8177d, emissiveIntensity: 0.6 });
    const f1 = new THREE.Mesh(flangeGeo, goldMat); f1.position.z = 0.46; reelGroup.add(f1);
    const f2 = new THREE.Mesh(flangeGeo, darkMat); f2.position.z = -0.46; reelGroup.add(f2);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 24).rotateX(Math.PI / 2), goldMat); reelGroup.add(hub);
    const core = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.55, 0.8, 36).rotateX(Math.PI / 2), darkMat); reelGroup.add(core);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.14, 0.055, 12, 56), magentaMat); ring.position.z = 0.52; reelGroup.add(ring);

    // Floating tickets
    const ticketGeo = new THREE.BoxGeometry(1.9, 0.85, 0.04);
    const ticketMat = new THREE.MeshStandardMaterial({ color: 0x241038, emissive: 0x5c1147, emissiveIntensity: 0.35, metalness: 0.3, roughness: 0.35 });
    const tickets = [[-2.4, 1.3, 0.6], [-1.7, -1.5, 1.1], [3.6, 1.5, -1.1]].map(([x, y, z], i) => {
      const m = new THREE.Mesh(ticketGeo, i === 1 ? goldMat : ticketMat);
      m.position.set(x, y, z); m.rotation.set(0.18, 0.38 - i * 0.3, -0.15 + i * 0.12);
      scene.add(m); return { m, y, p: i * 1.9 };
    });

    // Popcorn instanced particles
    const count = 64;
    const pop = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.1, 1), new THREE.MeshStandardMaterial({ color: 0xfce7b2, roughness: 0.8 }), count);
    const data = Array.from({ length: count }, (_, i) => ({ x: ((i * 73) % 140) / 10 - 7, y: ((i * 41) % 80) / 10 - 4, z: ((i * 29) % 50) / 10 - 3, s: 0.2 + (i % 5) * 0.06, p: i * 0.7 }));
    scene.add(pop);

    // Spotlight beams
    const beamGeo = new THREE.ConeGeometry(2.6, 12, 24, 1, true);
    const b1 = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xf02aa6, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    b1.position.set(-4, 4.2, -2); b1.rotation.z = -0.58; scene.add(b1);
    const b2 = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xf4c44e, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    b2.position.set(5.2, 4.6, -2.4); b2.rotation.z = 0.5; scene.add(b2);

    const dummy = new THREE.Object3D();
    let t0 = performance.now();
    const animate = () => {
      const elapsed = (performance.now() - t0) / 1000;
      if (!reducedMotion) reelGroup.rotation.z = -elapsed * 0.42;
      tickets.forEach((tk) => { tk.m.position.y = tk.y + Math.sin(elapsed + tk.p) * 0.22; });
      data.forEach((d, i) => {
        const y = ((((d.y + elapsed * d.s) + 4) % 8) + 8) % 8 - 4;
        dummy.position.set(d.x, y, d.z); dummy.rotation.set(elapsed + d.p, elapsed * 0.7, 0); dummy.scale.setScalar(1);
        dummy.updateMatrix(); pop.setMatrixAt(i, dummy.matrix);
      });
      pop.instanceMatrix.needsUpdate = true;
      renderer.render(scene, camera);
      if (!reducedMotion) requestAnimationFrame(animate);
    };
    animate();
    window.addEventListener('resize', () => {
      const w = heroWrap.clientWidth || window.innerWidth, h = heroWrap.clientHeight || 520;
      camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h);
    });
  }

  // ------------------------------------------------------------------
  // 5. Movie Discovery, Language Tabs, Animated Keycaps, Infinite Scroll
  // ------------------------------------------------------------------
  const grid = document.getElementById('movie-grid');
  if (grid) {
    let lang = grid.dataset.lang || 'te';
    let status = grid.dataset.status || 'now_playing';
    let city = grid.dataset.city || 'Hyderabad';
    let page = 1, totalPages = 1, loading = false, query = '', genreId = '';
    const msgBox = document.getElementById('catalog-message');
    const loadMoreBtn = document.getElementById('load-more-btn');

    const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const cardHtml = (m) => {
      const poster = m.poster_url
        ? `<img src="${esc(m.poster_url)}" alt="${esc(m.title)} poster" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" /><div style="display:none;flex-direction:column;padding:20px;"><strong class="font-display" style="font-size:1.5rem">${esc(m.title)}</strong><small style="color:#a79cbf">${esc(m.language_label)}</small></div>`
        : `<div style="display:flex;flex-direction:column;padding:20px;"><strong class="font-display" style="font-size:1.6rem">${esc(m.title)}</strong><small style="color:#a79cbf;margin-top:6px">${esc(m.language_label)} · Poster unavailable</small></div>`;
      const bookUrl = `/book/${m.id}?city=${encodeURIComponent(city)}&lang=${encodeURIComponent(m.language)}&title=${encodeURIComponent(m.title)}`;
      return `
        <div class="card-3d-wrap">
          <div class="card-3d">
            <article class="card-face">
              <div class="poster-stage">
                ${poster}
                <div class="poster-glare"></div>
                <button type="button" class="poster-overlay-btn btn-flip" aria-label="Details">i</button>
                <button type="button" class="poster-overlay-btn btn-trailer" data-cursor="trailer" data-trailer-id="${m.id}" data-trailer-title="${esc(m.title)}">▶ Trailer</button>
                ${m.vote_average > 0 ? `<span class="rating-chip">★ ${m.vote_average.toFixed(1)}</span>` : ''}
              </div>
              <div class="card-meta">
                <div>
                  <h3>${esc(m.title)}</h3>
                  <p class="sub">${esc(m.language_label)} · ${esc((m.genres || []).slice(0, 2).join(', ') || m.release_date.slice(0, 4) || 'Release')}</p>
                </div>
                <a data-curtain data-cursor="book" href="${bookUrl}" class="btn-primary">Book Tickets</a>
              </div>
            </article>
            <article class="card-face card-back">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                  <div>
                    <p class="kicker" style="margin-bottom:4px">${esc(m.language_label)} · ${esc((m.release_date || '').slice(0, 4) || 'TBA')}</p>
                    <h3 class="font-display" style="margin:0;font-size:1.7rem">${esc(m.title)}</h3>
                  </div>
                  <button type="button" class="poster-overlay-btn btn-unflip" style="position:static">↩</button>
                </div>
                <p style="font-size:0.84rem;color:#d7cee8;line-height:1.55;margin-top:12px;">${esc(m.overview)}</p>
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn-ghost" style="flex:1" data-cursor="trailer" data-trailer-id="${m.id}" data-trailer-title="${esc(m.title)}">Trailer</button>
                <a data-curtain data-cursor="book" href="${bookUrl}" class="btn-gold" style="flex:1">Book Now</a>
              </div>
            </article>
          </div>
        </div>`;
    };

    const bindCardEvents = () => {
      grid.querySelectorAll('.card-3d-wrap').forEach((wrap) => {
        if (wrap.dataset.bound) return;
        wrap.dataset.bound = '1';
        const card = wrap.querySelector('.card-3d');
        const glare = wrap.querySelector('.poster-glare');
        wrap.addEventListener('mousemove', (e) => {
          if (card.classList.contains('flipped')) return;
          const r = wrap.getBoundingClientRect();
          const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
          card.style.transform = `rotateX(${(0.5 - py) * 14}deg) rotateY(${(px - 0.5) * 14}deg) scale(1.02)`;
          if (glare) {
            glare.style.opacity = '0.4';
            glare.style.background = `radial-gradient(circle 210px at ${px * 100}% ${py * 100}%, rgba(255,255,255,0.4), transparent 72%)`;
          }
        });
        wrap.addEventListener('mouseleave', () => {
          card.style.transform = '';
          if (glare) glare.style.opacity = '0';
        });
        wrap.querySelector('.btn-flip')?.addEventListener('click', () => card.classList.add('flipped'));
        wrap.querySelector('.btn-unflip')?.addEventListener('click', () => card.classList.remove('flipped'));
      });
      grid.querySelectorAll('[data-trailer-id]').forEach((btn) => {
        if (btn.dataset.tbound) return;
        btn.dataset.tbound = '1';
        btn.addEventListener('click', async () => {
          if (!trailerModal) return;
          trailerModal.classList.add('open');
          const stage = document.getElementById('trailer-stage');
          const titleEl = document.getElementById('trailer-title');
          const metaEl = document.getElementById('trailer-meta');
          titleEl.textContent = btn.dataset.trailerTitle || 'Trailer';
          stage.innerHTML = '<div style="padding:80px 20px;text-align:center;color:#c7bddb">Loading official trailer…</div>';
          metaEl.innerHTML = '';
          try {
            const resp = await fetch(`/api/movies/${encodeURIComponent(btn.dataset.trailerId)}`);
            const d = await resp.json();
            if (d.trailer && d.trailer.key) {
              stage.innerHTML = `<iframe style="width:100%;aspect-ratio:16/9;border:0" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(d.trailer.key)}?autoplay=1&rel=0" allowfullscreen allow="autoplay;encrypted-media"></iframe>`;
            } else {
              stage.innerHTML = '<div style="padding:70px 20px;text-align:center;color:#d7cee8">No official YouTube trailer is available on TMDB yet.</div>';
            }
            const castText = (d.cast || []).map((c) => c.name).filter(Boolean).slice(0, 5).join(', ');
            metaEl.innerHTML = `<p style="color:#d7cee8;font-size:0.9rem;line-height:1.55">${esc(d.overview || '')}</p>${castText ? `<p style="color:#f4c44e;font-size:0.8rem"><strong>Cast:</strong> ${esc(castText)}</p>` : ''}`;
          } catch {
            stage.innerHTML = '<div style="padding:70px 20px;text-align:center;color:#fda4af">Could not load trailer right now.</div>';
          }
        });
      });
    };

    const loadMovies = async (append = false) => {
      if (loading) return;
      loading = true;
      if (!append) {
        page = 1;
        grid.innerHTML = '<div class="skeleton"></div>'.repeat(8);
        msgBox.innerHTML = '';
      }
      const qs = new URLSearchParams({ language: lang, status, page: String(page) });
      if (query) qs.set('query', query);
      if (genreId) qs.set('genreId', genreId);
      try {
        const res = await fetch(`/api/movies?${qs}`);
        const data = await res.json();
        totalPages = data.totalPages || 0;
        const movies = data.movies || [];
        if (!append) grid.innerHTML = '';
        if (data.message) {
          msgBox.innerHTML = `<div class="alert alert-warn">${esc(data.message)}</div>`;
        }
        if (movies.length === 0 && !append) {
          grid.innerHTML = `<div class="mm-glass" style="grid-column:1/-1;padding:36px;border-radius:18px;text-align:center;color:#cfc6e6">No matching movies found.</div>`;
        } else {
          grid.insertAdjacentHTML('beforeend', movies.map(cardHtml).join(''));
          bindCardEvents();
        }
        if (loadMoreBtn) loadMoreBtn.style.display = page < totalPages ? 'inline-flex' : 'none';
      } catch {
        if (!append) grid.innerHTML = '';
        msgBox.innerHTML = '<div class="alert alert-err">Unable to reach the movie catalog API.</div>';
      } finally {
        loading = false;
      }
    };

    document.querySelectorAll('[data-lang-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        lang = btn.dataset.langTab;
        document.querySelectorAll('[data-lang-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        loadMovies(false);
      });
    });
    document.querySelectorAll('[data-status-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        status = btn.dataset.statusTab;
        document.querySelectorAll('[data-status-tab]').forEach((b) => b.classList.toggle('gold-active', b === btn));
        loadMovies(false);
      });
    });
    const citySel = document.getElementById('city-select');
    if (citySel) citySel.addEventListener('change', () => { city = citySel.value; loadMovies(false); });
    const genreSel = document.getElementById('genre-select');
    if (genreSel) {
      fetch('/api/genres').then((r) => r.json()).then((d) => {
        (d.genres || []).forEach((g) => {
          const opt = document.createElement('option'); opt.value = String(g.id); opt.textContent = g.name; genreSel.appendChild(opt);
        });
      }).catch(() => {});
      genreSel.addEventListener('change', () => { genreId = genreSel.value; loadMovies(false); });
    }
    const searchInput = document.getElementById('movie-search');
    let searchTimer = null;
    let keyTimer = null;
    if (searchInput) {
      searchInput.addEventListener('keydown', (e) => {
        const k = e.key === ' ' ? 'SPACE' : e.key === 'Backspace' ? 'BACK' : e.key.toUpperCase();
        document.querySelectorAll('.keycap').forEach((el) => el.classList.toggle('active', el.dataset.key === k));
        clearTimeout(keyTimer);
        keyTimer = setTimeout(() => document.querySelectorAll('.keycap.active').forEach((el) => el.classList.remove('active')), 180);
      });
      searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { query = searchInput.value.trim(); loadMovies(false); }, 320);
      });
    }
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => { if (page < totalPages) { page += 1; loadMovies(true); } });
    }
    const sentinel = document.getElementById('scroll-sentinel');
    if (sentinel && 'IntersectionObserver' in window) {
      new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && !loading && page < totalPages) { page += 1; loadMovies(true); }
      }, { rootMargin: '280px' }).observe(sentinel);
    }

    loadMovies(false);
  }
})();
