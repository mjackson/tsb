(() => {
  "use strict";

  const DATA = window.TSB_DATA;
  if (!DATA) return;

  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // =========================================================================
  // 1. Blood-style Web Audio Synthesizer (ON by default, unlocks on gesture)
  //    Modeled directly on blood-lang.org's layered mechanical tab click (wA),
  //    harmonic copy arpeggio, section pop chimes, master highshelf+compressor,
  //    and optional 122 BPM sub-pulse.
  // =========================================================================
  const AudioEngine = (() => {
    const MUTE_KEY = "tsb-sound-muted";
    let ctx = null;
    let masterIn = null;
    let noiseBuf = null;
    let muted = false;
    try {
      muted = window.localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      muted = false;
    }

    let grooveOn = false;
    let grooveTimer = null;
    let kickParity = false;

    // Velocity-ducking state for rapid arrow-key stepping (Blood's Lv / Bv)
    let density = 0;
    let lastClickMs = -1e9;
    let chimeIdx = 0;

    const NOTES = {
      C6: 1046.5,
      E6: 1318.51,
      G6: 1567.98,
      B6: 1975.53,
      D7: 2349.32,
    };
    const POP_RING = [NOTES.E6, NOTES.G6, NOTES.B6, NOTES.D7];

    function syncUi() {
      const soundBtn = document.getElementById("sound-toggle");
      if (soundBtn) {
        soundBtn.setAttribute("aria-pressed", String(!muted));
        soundBtn.setAttribute("aria-label", muted ? "Unmute sound effects" : "Mute sound effects");
        soundBtn.title = muted
          ? "Sound off (click to unmute, or press M)"
          : "Sound on (click to mute, or press M)";
      }
      const grooveBtn = document.getElementById("groove-toggle");
      if (grooveBtn) grooveBtn.setAttribute("aria-pressed", String(grooveOn && !muted));
    }

    function ensureAudio() {
      if (muted) return null;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();

        // Warm analog master bus (highshelf -6dB @ 5.2kHz + gentle compressor)
        const gain = ctx.createGain();
        const shelf = ctx.createBiquadFilter();
        shelf.type = "highshelf";
        shelf.frequency.value = 5200;
        shelf.gain.value = -6;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -10;
        comp.knee.value = 6;
        comp.ratio.value = 8;
        comp.attack.value = 0.002;
        comp.release.value = 0.08;
        gain.connect(shelf).connect(comp).connect(ctx.destination);
        masterIn = gain;

        // Reusable 1s white-noise buffer for tactile paper/keycap transients
        const len = Math.floor(ctx.sampleRate);
        noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      }
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      return ctx;
    }

    function envGain(ac, target, start, peak, attack, decay) {
      const g = ac.createGain();
      g.gain.setValueAtTime(1e-4, start);
      g.gain.linearRampToValueAtTime(Math.max(1e-4, peak), start + attack);
      g.gain.exponentialRampToValueAtTime(1e-4, start + attack + decay);
      g.connect(target);
      return g;
    }

    function sineDrop(ac, target, start, fromHz, toHz, dur, peak, type = "sine") {
      const osc = ac.createOscillator();
      const g = envGain(ac, target, start, peak, 0.0015, dur);
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(40, fromHz), start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, toHz), start + dur);
      osc.connect(g);
      osc.start(start);
      osc.stop(start + dur + 0.025);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
    }

    // Layered mechanical tactile click (Blood's wA algorithm)
    function playTab(pitchScale = 1) {
      const ac = ensureAudio();
      if (!ac || !masterIn || !noiseBuf) return;

      const nowMs = performance.now();
      density = Math.min(1, density * Math.exp((lastClickMs - nowMs) / 900) + 0.12);
      lastClickMs = nowMs;

      const vol = 0.85 * (1 - 0.82 * Math.max(0, density - 0.2));
      if (vol < 0.02) return;

      const t = ac.currentTime;
      const bodyHz = (1500 + Math.random() * 180) * pitchScale;

      // 1. Filtered noise burst (keycap / ink stamp transient)
      const src = ac.createBufferSource();
      const bp = ac.createBiquadFilter();
      const ng = envGain(ac, masterIn, t, 0.19 * vol, 0.0008, 0.014);
      src.buffer = noiseBuf;
      bp.type = "bandpass";
      bp.Q.value = 1.1;
      bp.frequency.setValueAtTime(3400 * pitchScale, t);
      bp.frequency.exponentialRampToValueAtTime(2300 * pitchScale, t + 0.014);
      src.connect(bp).connect(ng);
      src.start(t, Math.random() * 0.4, 0.032);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        ng.disconnect();
      };

      // 2. Crisp mechanical snap
      sineDrop(ac, masterIn, t, bodyHz, bodyHz * 0.5, 0.022, 0.08 * vol);

      // 3. Warm low-end physical weight
      sineDrop(ac, masterIn, t, 210 * pitchScale, 120 * pitchScale, 0.04, 0.08 * vol);
    }

    // Crisp upward metric/switch glide (Blood's rN("tick"))
    function playTick() {
      const ac = ensureAudio();
      if (!ac || !masterIn) return;
      const t = ac.currentTime + 0.001;
      lastClickMs = performance.now();
      sineDrop(ac, masterIn, t, 660, 920, 0.048, 0.095, "sine");
      sineDrop(ac, masterIn, t, 1320, 1840, 0.03, 0.018, "triangle");
    }

    // 4-note ascending copy arpeggio (Blood's rN("copy"): C6 -> E6 -> G6 -> D7)
    function playCopy() {
      const ac = ensureAudio();
      if (!ac || !masterIn) return;
      const t = ac.currentTime + 0.002;
      lastClickMs = performance.now();
      const notes = [NOTES.C6, NOTES.E6, NOTES.G6, NOTES.D7];
      notes.forEach((hz, idx) => {
        const at = t + idx * 0.028;
        const last = idx === notes.length - 1;
        sineDrop(ac, masterIn, at, hz * 1.006, hz, last ? 0.36 : 0.2, last ? 0.075 : 0.06);
        sineDrop(ac, masterIn, at, hz * 2, hz * 2, last ? 0.14 : 0.09, 0.014);
      });
    }

    // Subtle harmonic two-note chime for section jumps & modal (Blood's rN("pop"))
    function playPop(dir = 1) {
      const ac = ensureAudio();
      if (!ac || !masterIn) return;
      const t = ac.currentTime + 0.002;
      lastClickMs = performance.now();
      chimeIdx = (chimeIdx + (dir >= 0 ? 1 : POP_RING.length - 1)) % POP_RING.length;
      const n1 = POP_RING[chimeIdx];
      const n2 = POP_RING[(chimeIdx + 1) % POP_RING.length];
      sineDrop(ac, masterIn, t, n1, n1, 0.24, 0.055);
      sineDrop(ac, masterIn, t, n1 * 2.76, n1 * 2.76, 0.07, 0.012);
      sineDrop(ac, masterIn, t + 0.04, n2, n2, 0.18, 0.028);
    }

    function playKick() {
      if (muted || !grooveOn) return;
      const ac = ensureAudio();
      if (!ac || !masterIn) return;
      const t = ac.currentTime;
      sineDrop(ac, masterIn, t, 118, 38, 0.15, 0.095);
      kickParity = !kickParity;
      document.documentElement.dataset.kick = kickParity ? "a" : "b";
    }

    function toggleMute() {
      muted = !muted;
      try {
        window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
      } catch {
        // ignore storage restrictions
      }
      if (muted && grooveTimer) {
        window.clearInterval(grooveTimer);
        grooveTimer = null;
        grooveOn = false;
        delete document.documentElement.dataset.kick;
      }
      syncUi();
      if (!muted) playTab(1.06);
    }

    function toggleGroove() {
      if (muted) {
        muted = false;
        try {
          window.localStorage.setItem(MUTE_KEY, "0");
        } catch {}
      }
      grooveOn = !grooveOn;
      if (grooveOn) {
        ensureAudio();
        playKick();
        grooveTimer = window.setInterval(playKick, Math.round(60000 / 122));
      } else {
        if (grooveTimer) window.clearInterval(grooveTimer);
        grooveTimer = null;
        delete document.documentElement.dataset.kick;
      }
      syncUi();
    }

    // Global subtle tactile click for any button or link (matches Blood's AA())
    let downX = 0;
    let downY = 0;
    document.addEventListener(
      "pointerdown",
      (e) => {
        downX = e.clientX;
        downY = e.clientY;
        if (!muted && ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
      },
      { passive: true }
    );
    document.addEventListener("click", (e) => {
      if (!(e.target instanceof Element)) return;
      if (performance.now() - lastClickMs < 60) return;
      if (e.detail && Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const el = e.target.closest("button, [role='button'], a");
      if (el && !el.closest(".cmd-box, #sound-toggle, #groove-toggle, [disabled]")) {
        playTab(0.96);
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden && grooveTimer) {
        window.clearInterval(grooveTimer);
        grooveTimer = null;
      } else if (!document.hidden && grooveOn && !muted && !grooveTimer) {
        grooveTimer = window.setInterval(playKick, Math.round(60000 / 122));
      }
    });

    syncUi();
    return {
      toggleMute,
      toggleGroove,
      playTab,
      playTick,
      playCopy,
      playPop,
      playClick: () => playTab(1),
    };
  })();

  document.getElementById("sound-toggle")?.addEventListener("click", () => {
    AudioEngine.toggleMute();
  });
  document.getElementById("groove-toggle")?.addEventListener("click", () => {
    AudioEngine.toggleGroove();
  });

  // =========================================================================
  // 2. Hero Interactive Token / AST Ink Field Canvas
  // =========================================================================
  function initInkField() {
    const canvas = document.getElementById("ink-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const TOKENS = [
      "interface", "type", "infer", "keyof", "extends", "readonly",
      "satisfies", "async", "=>", "<T>", "u8x16", "needs", "0x", "Span",
      "never", "unknown", "Promise<T>", "Record<K,V>", "AST"
    ];

    let w = 0;
    let h = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pointer = { x: -9999, y: -9999, active: false };
    let nodes = [];

    function resize() {
      const rect = canvas.parentElement.getBoundingClientRect();
      w = Math.max(300, rect.width);
      h = Math.max(300, rect.height);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = Math.min(46, Math.max(20, Math.floor((w * h) / 22000)));
      nodes = Array.from({ length: count }, (_, i) => ({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.28,
        vy: (Math.random() - 0.5) * 0.22,
        text: TOKENS[i % TOKENS.length],
        red: i % 5 === 0,
      }));
    }

    function draw() {
      ctx.clearRect(0, 0, w, h);
      ctx.font = '11px "IBM Plex Mono", ui-monospace, monospace';

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        if (!REDUCED_MOTION) {
          a.x += a.vx;
          a.y += a.vy;
          if (a.x < -60) a.x = w + 40;
          if (a.x > w + 60) a.x = -40;
          if (a.y < -20) a.y = h + 20;
          if (a.y > h + 20) a.y = -20;
        }

        const dxP = a.x - pointer.x;
        const dyP = a.y - pointer.y;
        const distP = Math.hypot(dxP, dyP);
        const nearPointer = pointer.active && distP < 190;

        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < 145) {
            const alpha = (1 - d / 145) * (nearPointer ? 0.34 : 0.08);
            ctx.strokeStyle = nearPointer
              ? `rgba(220, 31, 58, ${alpha.toFixed(3)})`
              : `rgba(140, 140, 150, ${alpha.toFixed(3)})`;
            ctx.lineWidth = nearPointer ? 1.1 : 0.7;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }

        if (nearPointer) {
          ctx.fillStyle = "rgba(244, 59, 85, 0.72)";
        } else if (a.red) {
          ctx.fillStyle = "rgba(220, 31, 58, 0.24)";
        } else {
          ctx.fillStyle = "rgba(150, 150, 158, 0.16)";
        }
        ctx.fillText(a.text, a.x, a.y);
      }

      if (!REDUCED_MOTION) requestAnimationFrame(draw);
    }

    const hero = document.getElementById("top");
    hero?.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active = true;
    });
    hero?.addEventListener("pointerleave", () => {
      pointer.active = false;
    });

    window.addEventListener("resize", resize);
    resize();
    draw();
  }

  // =========================================================================
  // 3. Meta Hydrations + Quickstart Tabs & Scrambled Copy Decode
  // =========================================================================
  function hydrateMeta() {
    const m = DATA.meta;
    const bs = m.benchmarkSummary;
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set("hero-win-badge", `${bs.totalWins}/${bs.totalBenchmarks}`);
    set("hero-bin-size", `${m.binaryMB} MB`);
    set("mem-bin-size", `${m.binaryMB} MB`);
    set("hero-bench-ratio", `${bs.totalWins}/${bs.totalBenchmarks}`);
    set("lib-stamp", String(m.libCount));
    set("lib-total-mib", `${m.libTotalMiB} MiB`);
    set("blood-loc-stamp", `${(m.bloodLoc / 1000).toFixed(1)}k`);
    set("blood-file-count", String(m.bloodFiles));
  }

  function decodeText(el, target) {
    const chars = "0123456789abcdefghijklmnopqrstuvwxyz×/#";
    let step = 0;
    const total = 8;
    const id = window.setInterval(() => {
      step += 1;
      if (step >= total) {
        el.textContent = target;
        window.clearInterval(id);
        return;
      }
      el.textContent = target
        .split("")
        .map((ch, idx) =>
          idx < (step / total) * target.length
            ? ch
            : chars[Math.floor(Math.random() * chars.length)]
        )
        .join("");
    }, 28);
  }

  function initQuickstart() {
    const tabs = document.querySelectorAll("#install-tabs [role='tab']");
    const panels = document.querySelectorAll(".qs-panels [data-panel]");

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        AudioEngine.playClick(720);
        const target = tab.dataset.tab;
        tabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
        panels.forEach((p) => {
          p.hidden = p.dataset.panel !== target;
        });
      });
    });

    panels.forEach((box) => {
      box.addEventListener("click", async () => {
        AudioEngine.playCopy();
        const text = box.dataset.copy || "";
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          // Fallback for restricted clipboard contexts
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        const label = box.querySelector(".dec-text");
        box.classList.add("copied");
        if (label) decodeText(label, "copied");
        window.setTimeout(() => {
          box.classList.remove("copied");
          if (label) decodeText(label, "copy");
        }, 1700);
      });
    });
  }

  // =========================================================================
  // 4. Multi-Competitor Benchmark Charts (Real-world repos + 4-engine CLI)
  // =========================================================================
  const ENGINE_META = {
    tsb: { label: "tsb (Blood)", color: "#dc1f3a", cls: "tsb", order: 0 },
    tsrs: { label: "tsrs (Rust)", color: "#a36d45", cls: "tsrs", order: 1 },
    "tsrs-fast": { label: "tsrs-fast (Rust)", color: "#75533c", cls: "tsrs-fast", order: 2 },
    tsgo: { label: "tsgo (Go 7.1.2)", color: "#434654", cls: "tsgo", order: 3 },
  };

  function engineInfo(name) {
    return (
      ENGINE_META[name] || {
        label: name,
        color: "#526270",
        cls: "other",
        order: 9,
      }
    );
  }

  function formatMetric(val, metric) {
    if (val == null) return "—";
    if (metric === "rssMiB") {
      return val >= 100 ? `${val.toFixed(0)} MiB` : `${val.toFixed(1)} MiB`;
    }
    if (val < 1) return `${val.toFixed(3)} ms`;
    if (val >= 100) return `${val.toFixed(1)} ms`;
    return `${val.toFixed(2)} ms`;
  }

  function formatRatio(val) {
    if (typeof val !== "number") return "—";
    return val.toFixed(2);
  }

  function byId(suite, id) {
    return suite.rows.find((r) => r.id === id) || suite.rows[0];
  }

  const SUITE_HEADLINES = {
    realworld: (suite, metric) => {
      const tf = byId(suite, "type-fest");
      if (metric === "rssMiB") {
        return {
          stamp: `${tf.ratios.tsgo.rss}×`,
          copy: `less RAM than <code>tsgo</code> on <code>type-fest</code> (<strong>${tf.engines.tsb.rssMiB} MiB</strong> vs <strong>${tf.engines.tsgo.rssMiB} MiB</strong>).`,
        };
      }
      return {
        stamp: `${tf.speedupWall}×`,
        copy: `faster than <code>tsgo</code> on <code>type-fest</code>. <strong>${suite.wins}/${suite.totalPackages}</strong> pinned open-source TypeScript repos faster than <code>tsgo</code>.`,
      };
    },
    check: (suite, metric) => {
      const r8 = byId(suite, "app-8");
      const r512 = byId(suite, "app-512");
      if (metric === "cpuMs") {
        return {
          stamp: `${r8.ratios.tsgo.cpu}×`,
          copy: `less CPU than <code>tsgo</code> (<strong>${r8.ratios.tsrs.cpu}×</strong> less than <code>tsrs</code>) on 8-module type-check.`,
        };
      }
      if (metric === "rssMiB") {
        return {
          stamp: `${r8.ratios.tsgo.rss}×`,
          copy: `less RAM than <code>tsgo</code> and <strong>${r8.ratios.tsrs.rss}×</strong> less than <code>tsrs</code> on type-check.`,
        };
      }
      return {
        stamp: `${r8.ratios.tsgo.wall}×`,
        copy: `faster than <code>tsgo</code> and <strong>${r8.ratios.tsrs.wall}×</strong> faster than <code>tsrs</code> on type-check (512 modules: <strong>${r512.engines.tsb.wallMs} ms</strong>).`,
      };
    },
    builds: (suite, metric) => {
      const r8 = byId(suite, "app-8");
      const r512 = byId(suite, "app-512");
      if (metric === "cpuMs") {
        return {
          stamp: `${r8.ratios.tsgo.cpu}×`,
          copy: `less CPU than <code>tsgo</code> (<strong>${r8.ratios.tsrs.cpu}×</strong> less than <code>tsrs</code>) on fresh ESM + source-map builds.`,
        };
      }
      if (metric === "rssMiB") {
        return {
          stamp: `${r8.ratios.tsgo.rss}×`,
          copy: `less peak RAM than <code>tsgo</code> and <strong>${r512.ratios.tsrs.rss}×</strong> less than <code>tsrs</code> at 512 modules.`,
        };
      }
      return {
        stamp: `${r8.ratios.tsgo.wall}×`,
        copy: `faster than <code>tsgo</code> and <strong>${r8.ratios.tsrs.wall}×</strong> faster than <code>tsrs</code> on fresh builds (512 modules: <strong>${r512.engines.tsb.wallMs} ms</strong>).`,
      };
    },
    solution: (suite, metric) => {
      const ed = byId(suite, "monorepo-edit");
      const cold = byId(suite, "monorepo-cold");
      if (metric === "rssMiB") {
        return {
          stamp: `${ed.ratios.tsgo.rss}×`,
          copy: `less RAM than <code>tsgo</code> and <strong>${ed.ratios.tsrs.rss}×</strong> less than <code>tsrs</code> on a 16-package <code>-b</code> edit.`,
        };
      }
      if (metric === "cpuMs") {
        return {
          stamp: `${cold.ratios.tsgo.cpu}×`,
          copy: `less CPU than <code>tsgo</code> on a cold 16-package monorepo DAG build (<strong>${cold.ratios.tsrs.cpu}×</strong> less than <code>tsrs</code>).`,
        };
      }
      return {
        stamp: `${ed.ratios.tsgo.wall}×`,
        copy: `faster than <code>tsgo</code> and <strong>${ed.ratios.tsrs.wall}×</strong> faster than <code>tsrs</code> on a 16-package monorepo edit (<strong>${ed.engines.tsb.wallMs} ms</strong>).`,
      };
    },
    edit: (suite, metric) => {
      const r512 = byId(suite, "app-512");
      if (metric === "rssMiB") {
        return {
          stamp: `${r512.ratios.tsgo.rss}×`,
          copy: `less RAM than <code>tsgo</code> (<strong>${r512.ratios.tsrs.rss}×</strong> less than <code>tsrs</code>) on a 512-module 1-file edit.`,
        };
      }
      if (metric === "cpuMs") {
        return {
          stamp: `${r512.ratios.tsgo.cpu}×`,
          copy: `less CPU than <code>tsgo</code> and <strong>${r512.ratios.tsrs.cpu}×</strong> less than <code>tsrs</code> on a 512-module edit.`,
        };
      }
      return {
        stamp: `${r512.ratios.tsgo.wall}×`,
        copy: `faster than <code>tsgo</code> and <strong>${r512.ratios.tsrs.wall}×</strong> faster than <code>tsrs</code> on a 512-module single-file edit (<strong>${r512.engines.tsb.wallMs} ms</strong>).`,
      };
    },
    unchanged: (suite, metric) => {
      const r128 = byId(suite, "app-128");
      const r512 = byId(suite, "app-512");
      if (metric === "rssMiB") {
        return {
          stamp: `${r512.ratios.tsgo.rss}×`,
          copy: `less RAM than <code>tsgo</code> and <strong>${r512.ratios.tsrs.rss}×</strong> less than <code>tsrs</code> on 512 modules (<strong>${r512.engines.tsb.rssMiB} MiB</strong>).`,
        };
      }
      if (metric === "cpuMs") {
        return {
          stamp: `${r128.ratios.tsgo.cpu}×`,
          copy: `less CPU than <code>tsgo</code> and <strong>${r128.ratios.tsrs.cpu}×</strong> less than <code>tsrs</code> on warm unchanged builds.`,
        };
      }
      return {
        stamp: `${r128.ratios.tsgo.wall}×`,
        copy: `faster than <code>tsgo</code> and <strong>${r128.ratios.tsrs.wall}×</strong> faster than <code>tsrs</code> on warm rebuilds (512 modules: <strong>${r512.engines.tsb.wallMs} ms</strong>).`,
      };
    },
    declarations: (suite, metric) => {
      const up = byId(suite, "upstream-ts");
      if (metric === "cpuMs") {
        return {
          stamp: `${up.ratios.tsgo.cpu}×`,
          copy: `less CPU than <code>tsgo</code> and <strong>${up.ratios.tsrs.cpu}×</strong> less than <code>tsrs</code> emitting <code>.d.ts</code> declarations.`,
        };
      }
      if (metric === "rssMiB") {
        return {
          stamp: `${up.ratios.tsgo.rss}×`,
          copy: `less RAM than <code>tsgo</code> and <strong>${up.ratios.tsrs.rss}×</strong> less than <code>tsrs</code> emitting strict ES2022 + DOM declarations.`,
        };
      }
      return {
        stamp: `${up.ratios.tsgo.wall}×`,
        copy: `faster than <code>tsgo</code> and <strong>${up.ratios.tsrs.wall}×</strong> faster than <code>tsrs</code> emitting <code>.d.ts</code> on upstream TypeScript API modules (<strong>${up.engines.tsb.wallMs} ms</strong>).`,
      };
    },
    inMemory: (suite) => ({
      stamp: `${suite.maxSpeedup}×`,
      copy: `peak speedup on <code>chain-256 project</code>. <strong>${suite.wins}/${suite.totalRows}</strong> in-memory scan, parse, bind, check, and linked wins.`,
    }),
  };

  function initBenchmarks() {
    let activeSuite = "realworld";
    let activeMetric = "wallMs";
    let showAllRealworld = false;

    const suiteTabs = document.querySelectorAll("#bench-tabs [role='tab']");
    const metricBtns = document.querySelectorAll("#metric-switch button");
    const metricSwitch = document.getElementById("metric-switch");
    const cpuBtn = document.querySelector('#metric-switch button[data-metric="cpuMs"]');
    const legendEl = document.getElementById("chart-legend");
    const rowsEl = document.getElementById("chart-rows");
    const stampValEl = document.getElementById("bench-stamp-val");
    const stampCopyEl = document.getElementById("bench-stamp-copy");
    const metaNoteEl = document.getElementById("bench-meta-note");
    const moreWrap = document.getElementById("chart-more-wrap");
    const moreBtn = document.getElementById("chart-more-btn");

    let hasRenderedOnce = false;

    function render() {
      const suite = DATA.benchmarks[activeSuite];
      if (!suite || !rowsEl) return;

      const isInMem = activeSuite === "inMemory";
      const isRealworld = activeSuite === "realworld";

      if (metricSwitch) metricSwitch.style.display = isInMem ? "none" : "inline-flex";
      if (cpuBtn) cpuBtn.style.display = isRealworld ? "none" : "";
      if (isRealworld && activeMetric === "cpuMs") {
        activeMetric = "wallMs";
        metricBtns.forEach((b) =>
          b.setAttribute("aria-pressed", String(b.dataset.metric === activeMetric))
        );
      }

      const metric = isInMem ? "wallMs" : activeMetric;
      const metricKey = metric === "cpuMs" ? "cpu" : metric === "rssMiB" ? "rss" : "wall";

      if (metaNoteEl) {
        metaNoteEl.innerHTML = isRealworld
          ? `Apple M5 Pro · 5 warm rounds · unmodified <code>tsconfig.json</code> · cold check (<code>--incremental false</code>) · 0 crashes · 17/17 injected <code>TS2322</code> fault checks passing.`
          : isInMem
            ? `Apple M5 Pro · 40 warm samples · parity-verified traces before every timed pass.`
            : `Apple M5 Pro · 20 rounds · strict 4-way <code>--listFiles</code> / SHA-256 input &amp; output parity across <code>tsb</code>, <code>tsgo</code> 7.1.2, <code>tsrs</code> 7.1.0, and <code>tsrs-fast</code>.`;
      }

      // Update rail stamp with rolling transition
      const hl = SUITE_HEADLINES[activeSuite](suite, metric);
      if (stampValEl) {
        stampValEl.classList.add("rolling");
        window.setTimeout(() => {
          stampValEl.textContent = hl.stamp;
          stampValEl.classList.remove("rolling");
        }, 120);
      }
      if (stampCopyEl) stampCopyEl.innerHTML = hl.copy;

      const engOrder = [];
      for (const r of suite.rows) {
        for (const k of Object.keys(r.engines || {})) {
          if (!engOrder.includes(k)) engOrder.push(k);
        }
      }
      engOrder.sort((a, b) => engineInfo(a).order - engineInfo(b).order);

      if (legendEl) {
        legendEl.innerHTML =
          engOrder
            .map((e) => {
              const info = engineInfo(e);
              return `<span class="legend-item"><i class="legend-dot" style="background:${info.color}"></i>${info.label}</span>`;
            })
            .join("") +
          `<span class="legend-item" style="color:var(--ink-3);margin-left:auto">lower is better</span>`;
      }

      const visibleRows =
        isRealworld && !showAllRealworld ? suite.rows.slice(0, 10) : suite.rows;

      if (moreWrap && moreBtn) {
        moreWrap.hidden = !isRealworld || suite.rows.length <= 10;
        moreBtn.textContent = showAllRealworld
          ? "show top 10 repos"
          : `show all ${suite.rows.length} pinned repos`;
      }

      rowsEl.innerHTML = visibleRows
        .map((row) => {
          const vals = engOrder
            .map((e) => row.engines[e]?.[metric])
            .filter((v) => typeof v === "number");
          const maxVal = Math.max(...vals, 0.0001);

          const tsgoRatio = row.ratios?.tsgo?.[metricKey];
          const tsrsRatio = row.ratios?.tsrs?.[metricKey];
          const suffix =
            metric === "rssMiB" ? "× less RAM" : metric === "cpuMs" ? "× less CPU" : "×";

          const ratioBadges = [];
          if (typeof tsgoRatio === "number") {
            const cls = tsgoRatio >= 1 ? "chart-row-ratio" : "chart-row-ratio chart-row-ratio-dim";
            ratioBadges.push(
              `<span class="${cls}">${formatRatio(tsgoRatio)}${suffix} vs tsgo</span>`
            );
          }
          if (typeof tsrsRatio === "number") {
            const cls =
              tsrsRatio >= 1
                ? "chart-row-ratio-sec"
                : "chart-row-ratio-sec chart-row-ratio-dim";
            ratioBadges.push(
              `<span class="${cls}">${formatRatio(tsrsRatio)}${suffix} vs tsrs</span>`
            );
          }

          const barsHtml = engOrder
            .map((eng) => {
              const val = row.engines[eng]?.[metric];
              if (typeof val !== "number") return "";
              const pct = Math.max(3, (val / maxVal) * 100);
              const info = engineInfo(eng);
              const isTsb = eng === "tsb";
              const initialStyle = hasRenderedOnce ? "" : ` style="width:${pct.toFixed(2)}%"`;
              return `
                <div class="bar-line">
                  <span class="bar-eng ${isTsb ? "bar-eng-tsb" : ""}">${eng}</span>
                  <div class="bar-track">
                    <div class="bar-fill bar-fill-${info.cls}" data-width="${pct.toFixed(2)}%"${initialStyle}></div>
                  </div>
                  <span class="bar-val ${isTsb ? "bar-val-tsb" : ""}">${formatMetric(val, metric)}</span>
                </div>`;
            })
            .join("");

          const subNote =
            row.note && row.note !== "check + fault PASS"
              ? `<span class="chart-row-sub">${row.note}</span>`
              : "";

          return `
            <div class="chart-row">
              <div class="chart-row-head">
                <div class="chart-row-title">
                  <span class="chart-row-label">${row.label}</span>
                  ${subNote}
                </div>
                <div class="chart-row-ratios">${ratioBadges.join("")}</div>
              </div>
              <div class="bar-stack">${barsHtml}</div>
            </div>`;
        })
        .join("");

      if (hasRenderedOnce) {
        requestAnimationFrame(() => {
          rowsEl.querySelectorAll(".bar-fill").forEach((el) => {
            el.style.width = el.dataset.width;
          });
        });
      }
      hasRenderedOnce = true;
    }

    suiteTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        AudioEngine.playClick(660);
        activeSuite = tab.dataset.suite;
        suiteTabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
        render();
      });
    });

    metricBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        AudioEngine.playTick();
        activeMetric = btn.dataset.metric;
        metricBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        render();
      });
    });

    moreBtn?.addEventListener("click", () => {
      AudioEngine.playTick();
      showAllRealworld = !showAllRealworld;
      render();
    });

    render();
  }

  // =========================================================================
  // 5. Memory / Zero GC 4-Engine Pillar Visualizer
  // =========================================================================
  function initMemoryBlocks() {
    const container = document.getElementById("mem-blocks");
    if (!container) return;

    const b512 = DATA.benchmarks.builds?.rows.find((r) => r.id === "app-512");
    const e512 = DATA.benchmarks.edit?.rows.find((r) => r.id === "app-512");
    const u512 = DATA.benchmarks.unchanged?.rows.find((r) => r.id === "app-512");

    const cards = [
      { title: "512-mod fresh", row: b512 },
      { title: "512-mod 1-file edit", row: e512 },
      { title: "512-mod unchanged", row: u512 },
    ].filter((c) => c.row);

    const engs = ["tsb", "tsrs", "tsrs-fast", "tsgo"];
    const shortLbl = { tsb: "tsb", tsrs: "tsrs", "tsrs-fast": "fast", tsgo: "tsgo" };

    const globalMax = Math.max(
      ...cards.flatMap((c) =>
        engs.map((e) => c.row.engines[e]?.rssMiB || 0)
      ),
      90
    );

    container.innerHTML = cards
      .map(({ title, row }) => {
        const colsHtml = engs
          .map((e) => {
            const val = row.engines[e]?.rssMiB;
            if (typeof val !== "number") return "";
            const h = Math.max(7, (val / globalMax) * 100);
            const cls = engineInfo(e).cls;
            return `
              <div class="mem-col">
                <span class="mem-num">${val.toFixed(1)}</span>
                <div class="mem-pillar mem-pillar-${cls}" style="height:${h.toFixed(1)}%"></div>
              </div>`;
          })
          .join("");

        const footHtml = engs
          .map((e) =>
            e === "tsb"
              ? `<span style="color:var(--ink-1)">${shortLbl[e]}</span>`
              : `<span>${shortLbl[e]}</span>`
          )
          .join("");

        return `
          <div class="mem-card">
            <div class="mem-card-title">
              <span>${title}</span>
              <span class="mem-ratio">${formatRatio(row.ratios.tsgo.rss)}×</span>
            </div>
            <div class="mem-visual">${colsHtml}</div>
            <div class="mem-foot">${footHtml}</div>
          </div>`;
      })
      .join("");
  }

  // =========================================================================
  // 6. Interactive 116-Library On-Demand Index Visualizer
  // =========================================================================
  const LIB_SCENARIOS = {
    array: {
      code: `const scores: Record<string, number> = { tsb: 46 };\nconst labels = Object.keys(scores).map((k) => k.toUpperCase());`,
      activeFiles: ["lib.es5.d.ts"],
      decls: ["Array<T>", "Record<K, T>", "ObjectConstructor", "String"],
      parsedKiB: 14.8,
    },
    dom: {
      code: `const link = document.createElement("a");\nlink.href = "https://mjackson.me/tsb";\nlink.style.color = "#dc1f3a";`,
      activeFiles: ["lib.es5.d.ts", "lib.dom.d.ts"],
      decls: ["Document", "HTMLAnchorElement", "HTMLElement", "CSSStyleDeclaration"],
      parsedKiB: 41.2,
    },
    async: {
      code: `const cache = new Map<string, Promise<number>>();\nexport const done = Promise.all([...cache.values()]);`,
      activeFiles: [
        "lib.es5.d.ts",
        "lib.es2015.core.d.ts",
        "lib.es2015.collection.d.ts",
        "lib.es2015.iterable.d.ts",
        "lib.es2015.promise.d.ts",
      ],
      decls: ["Map<K, V>", "IterableIterator<T>", "PromiseConstructor", "Promise<T>"],
      parsedKiB: 29.6,
    },
  };

  function initLibraries() {
    const grid = document.getElementById("lib-grid");
    const codeEl = document.getElementById("lib-snippet-code");
    const readoutEl = document.getElementById("lib-readout");
    const hoverEl = document.getElementById("lib-hover-name");
    const tabs = document.querySelectorAll("#lib-tabs [role='tab']");
    if (!grid) return;

    const libs = DATA.libraries || [];
    const totalKiB = libs.reduce((s, l) => s + l.bytes, 0) / 1024;

    grid.innerHTML = libs
      .map(
        (lib, idx) =>
          `<div class="lib-cell ${lib.indexed ? "is-indexed" : ""}" data-idx="${idx}" data-name="${lib.name}" title="${lib.name} (${(lib.bytes / 1024).toFixed(1)} KiB)"></div>`
      )
      .join("");

    grid.addEventListener("pointerover", (e) => {
      const cell = e.target.closest(".lib-cell");
      if (!cell || !hoverEl) return;
      const lib = libs[Number(cell.dataset.idx)];
      if (!lib) return;
      const tag = lib.indexed ? " · .tsb-index" : "";
      hoverEl.textContent = `${lib.name} (${(lib.bytes / 1024).toFixed(1)} KiB${tag})`;
    });

    function selectScenario(key) {
      const sc = LIB_SCENARIOS[key];
      if (!sc) return;
      if (codeEl) codeEl.textContent = sc.code;
      const activeSet = new Set(sc.activeFiles);
      const skippedPct = ((1 - sc.parsedKiB / totalKiB) * 100).toFixed(1);

      if (readoutEl) {
        readoutEl.innerHTML = `
          <span class="lib-readout-big">${skippedPct}% skipped</span>
          <span>~<strong>${sc.parsedKiB} KiB</strong> parsed on demand out of <strong>${(totalKiB / 1024).toFixed(2)} MiB</strong></span>
          <span class="lib-decls">xxh64 hits: <code>${sc.decls.join("</code>, <code>")}</code></span>`;
      }

      grid.querySelectorAll(".lib-cell").forEach((cell) => {
        cell.classList.toggle("is-active", activeSet.has(cell.dataset.name));
      });
    }

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        AudioEngine.playClick(690);
        tabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
        selectScenario(tab.dataset.scenario);
      });
    });

    selectScenario("array");
  }

  // =========================================================================
  // 7. Interactive Drop-In CLI Terminal Simulator
  // =========================================================================
  const CLI_SCENES = {
    check: {
      title: "~/app — tsb --noEmit",
      lines: [
        `<span class="t-prompt">$</span> tsb -p tsconfig.json --noEmit`,
        `<span class="t-cyan">src/router.ts</span><span class="t-dim">(42,19):</span> <span class="t-red">error TS2322:</span> Type 'string' is not assignable to type 'number'.`,
        ``,
        `  <span class="t-dim">42</span>  const port: number = env.PORT`,
        `  <span class="t-dim">  </span>                     <span class="t-red">~~~~~~~~</span>`,
        ``,
        `<span class="t-dim">Checked 128 modules + indexed ES2015/DOM libs in</span> <span class="t-ok">5.4 ms</span> <span class="t-dim">(tsrs: 10.6 ms · tsgo: 21.3 ms)</span>`,
        `<span class="t-red">Found 1 error.</span>`,
      ],
    },
    build: {
      title: "~/monorepo — tsb -b",
      lines: [
        `<span class="t-prompt">$</span> tsb -b packages/core packages/api packages/web`,
        `<span class="t-dim">[wave 1/3]</span> building <strong>core</strong> + <strong>schema</strong> (parallel) ............ <span class="t-ok">9.8 ms</span>`,
        `<span class="t-dim">[wave 2/3]</span> building <strong>api</strong> + <strong>client</strong> (in-memory .d.ts) ..... <span class="t-ok">12.4 ms</span>`,
        `<span class="t-dim">[wave 3/3]</span> building <strong>web</strong> + <strong>12 leaf packages</strong> .............. <span class="t-ok">14.7 ms</span>`,
        ``,
        `<span class="t-ok">16-package solution build complete in 36.9 ms.</span> <span class="t-dim">(tsrs: 53.9 ms · tsgo: 66.5 ms)</span>`,
      ],
    },
    watch: {
      title: "~/app — tsb -w (native FSEvents)",
      lines: [
        `<span class="t-prompt">$</span> tsb -w -p tsconfig.json`,
        `<span class="t-dim">[20:14:02]</span> Starting native FSEvents watcher (512 modules)...`,
        `<span class="t-dim">[20:14:02]</span> Initial build complete in <span class="t-ok">51.1 ms</span> <span class="t-dim">(0 errors)</span>`,
        ``,
        `<span class="t-dim">[20:14:09]</span> File change detected: <span class="t-cyan">src/leaf_419.ts</span>`,
        `<span class="t-dim">[20:14:09]</span> Public declaration summary unchanged — reusing 511 cached modules`,
        `<span class="t-dim">[20:14:09]</span> Incremental rebuild complete in <span class="t-ok">6.4 ms</span> <span class="t-dim">(tsrs: 15.7 ms · tsgo: 29.4 ms)</span>`,
      ],
    },
    emit: {
      title: "~/sdk — tsb (ESM + .d.ts + maps)",
      lines: [
        `<span class="t-prompt">$</span> tsb --declaration --declarationMap --sourceMap`,
        `<span class="t-dim">emit</span> dist/index.js          <span class="t-dim">4.2 KiB</span>`,
        `<span class="t-dim">emit</span> dist/index.js.map      <span class="t-dim">6.8 KiB</span>`,
        `<span class="t-dim">emit</span> dist/index.d.ts        <span class="t-dim">1.9 KiB</span>`,
        `<span class="t-dim">emit</span> dist/index.d.ts.map    <span class="t-dim">2.1 KiB</span>`,
        ``,
        `<span class="t-ok">Built upstream TypeScript API declarations in 6.6 ms</span> <span class="t-dim">(tsrs: 13.0 ms · tsgo: 21.5 ms)</span>`,
      ],
    },
    rsp: {
      title: "~/ci — tsb @args.rsp",
      lines: [
        `<span class="t-prompt">$</span> cat args.rsp`,
        `<span class="t-dim">-p tsconfig.ci.json --strict --isolatedDeclarations --noEmitOnError</span>`,
        `<span class="t-prompt">$</span> tsb @args.rsp`,
        `<span class="t-dim">Expanded response file: 5 flags · 512 roots · skipLibCheck=true</span>`,
        `<span class="t-ok">0 errors in 3.3 ms</span> <span class="t-dim">(warm unchanged · 7.4 MiB peak RSS vs 75.5 MiB tsgo)</span>`,
      ],
    },
  };

  function initTerminal() {
    const outEl = document.getElementById("terminal-out");
    const titleEl = document.getElementById("term-title");
    const replayBtn = document.getElementById("term-replay");
    const tabs = document.querySelectorAll("#cli-tabs [role='tab']");
    if (!outEl) return;

    let activeCmd = "check";
    let timers = [];

    function clearTimers() {
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
    }

    function play(cmd) {
      clearTimers();
      const scene = CLI_SCENES[cmd];
      if (!scene) return;
      if (titleEl) titleEl.textContent = scene.title;
      outEl.innerHTML = "";

      if (REDUCED_MOTION) {
        outEl.innerHTML = scene.lines.join("\n");
        return;
      }

      scene.lines.forEach((line, idx) => {
        const t = window.setTimeout(() => {
          outEl.innerHTML += (idx === 0 ? "" : "\n") + line;
        }, idx * 75);
        timers.push(t);
      });
    }

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        AudioEngine.playClick(620);
        activeCmd = tab.dataset.cmd;
        tabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
        play(activeCmd);
      });
    });

    replayBtn?.addEventListener("click", () => {
      AudioEngine.playClick(780);
      play(activeCmd);
    });

    play(activeCmd);
  }

  // =========================================================================
  // 8. Verbatim Blood Source Tabs (with lightweight Blood syntax highlighting)
  // =========================================================================
  const BLOOD_FILES = {
    scanner: {
      path: "src/syntax/scanner.blood",
      caption: "SIMD u8x16 scanner with Blood compile-time contracts",
      code: `priv fn skip_spaces(input: [u8], start: u64) -> u64
    requires start <= input.len()
    ensures { r => r >= start && r <= input.len() } {
    let i = start
    let sp = std.simd.u8x16.splat(32u8)
    while i + 16 <= input.len() {
        let v = std.simd.u8x16.load_slice(input, i)
        let mask = std.simd.boolx16.bitmask(v != sp) & 0xffffu32
        if mask != 0 { return i + mask.trailing_zeros().to_u64() }
        i += 16
    }
    while i < input.len() && input[i] == 32 { i += 1 }
    i
}`,
    },
    main: {
      path: "src/main.blood",
      caption: "Typed Blood effects keep every OS capability at the CLI boundary",
      code: `namespace tsb

pub fn main() -> u8
    needs { std.sys.Env, std.sys.Fs, std.sys.Stdio, std.sys.Clock }
    fails { std.sys.IoError } {
    provide { std.tasks.PoolTasks } {
        let norm = expand_and_normalize_args(std.os.args())
        if !norm.1.is_empty() {
            std.sys.Stdio.eprintln("tsb: \${norm.1}")
            return 1
        }
        let args = norm.0
        if !args.is_empty() && (args[0] == "-b" || args[0] == "--build") {
            return build_solution(args)?
        }
        if args.contains("--watch") || args.contains("-w") {
            return watch_project(args)?
        }
        // ...
    }
}`,
    },
    compiler: {
      path: "src/compiler.blood",
      caption: "Pure zero-I/O compiler entry point — deterministic & property-testable",
      code: `namespace tsb

pub struct Output {
    pub js: str
    pub diagnostics: Vec<Diagnostic>
}

pub fn compile(source: str) -> Output fails { Unsupported } {
    let file = parse(source)?
    let bindings = bind_file(source, file)
    let checked = check_source(source, file, bindings, CheckOptions {}, false)
    if checked.unsupported is .Some(at) { fail Unsupported { at } }
    let js = emit(source, file, bindings, checked.facts)?
    Output { js: move js, diagnostics: checked.diagnostics }
}`,
    },
    index: {
      path: "src/program/library_index.blood",
      caption: "xxh64-checksummed declaration index for on-demand lib.*.d.ts loading",
      code: `// Installed libraries can ship a dependency index. No AST or type IDs
// survive installation. Verify the original bytes on every build.
priv const INDEX_VERSION: u64 = 1

priv fn valid_library_index(data: [u8], text: str) -> bool {
    if data.len() < 56 ||
        std.bytes.load_u64_le(data, 0) != INDEX_VERSION ||
        std.bytes.load_u64_le(data, 8) != std.hash.xxh64(text, 0) ||
        std.bytes.load_u64_le(data, 16) != std.hash.xxh64(data[24..data.len()], 0) {
        return false
    }
    true
}`,
    },
  };

  function highlightBlood(src) {
    const esc = src
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    // Single-pass tokenizer so tags never corrupt each other
    const re =
      /(\/\/[^\n]*)|("(?:[^"\\]|\\.)*")|(@[a-zA-Z_]\w*(?:\([^)]*\))?)|\b(needs|fails|requires|ensures|provide)\b|\b(namespace|pub|priv|fn|let|mut|const|struct|enum|if|else|while|for|in|return|match|move|is|fail|true|false)\b|\b(u8|u16|u32|u64|bool|str|Vec|Option|Output|Diagnostic|Span)\b|\b(0x[0-9a-fA-F]+(?:u32|u64)?|\d+(?:u8|u32|u64)?)\b/g;

    return esc.replace(re, (m, cmt, str, attr, eff, kw, ty, num) => {
      if (cmt) return `<span class="tok-cmt">${cmt}</span>`;
      if (str) return `<span class="tok-str">${str}</span>`;
      if (attr) return `<span class="tok-attr">${attr}</span>`;
      if (eff) return `<span class="tok-eff">${eff}</span>`;
      if (kw) return `<span class="tok-kw">${kw}</span>`;
      if (ty) return `<span class="tok-ty">${ty}</span>`;
      if (num) return `<span class="tok-num">${num}</span>`;
      return m;
    });
  }

  function initBloodCode() {
    const blockEl = document.getElementById("code-block");
    const pathEl = document.getElementById("code-path");
    const capEl = document.getElementById("code-caption");
    const tabs = document.querySelectorAll("#code-tabs [role='tab']");
    if (!blockEl) return;

    function show(key) {
      const f = BLOOD_FILES[key];
      if (!f) return;
      if (pathEl) pathEl.textContent = f.path;
      if (capEl) capEl.textContent = f.caption;
      blockEl.innerHTML = highlightBlood(f.code);
    }

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        AudioEngine.playClick(640);
        tabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
        show(tab.dataset.file);
      });
    });

    show("scanner");
  }

  // =========================================================================
  // 9. Honest Conformance Scoreboard
  // =========================================================================
  function initScoreboard() {
    const list = document.getElementById("score-list");
    if (list) {
      list.innerHTML = (DATA.conformance || [])
        .map((item) => {
          const pct = item.total > 0 ? (item.passed / item.total) * 100 : 0;
          const full = item.passed === item.total && item.total > 0;
          const pctStr = full ? "100%" : `${pct.toFixed(1)}%`;
          return `
            <div class="score-row">
              <div class="score-head">
                <span class="score-area">${item.area}</span>
                <span class="score-nums">
                  ${item.passed.toLocaleString()} / ${item.total.toLocaleString()}
                  <span class="${full ? "score-pct-full" : ""}">(${pctStr})</span>
                </span>
              </div>
              <div class="score-track">
                <div class="score-fill ${full ? "" : "score-fill-wip"}" style="width:${Math.max(pct, item.passed > 0 ? 2 : 0).toFixed(1)}%"></div>
              </div>
              <div class="score-note">${item.note}</div>
            </div>`;
        })
        .join("");
    }

    const pills = document.getElementById("repo-pills");
    const rw = DATA.benchmarks.realworld;
    if (pills && rw?.rows?.length) {
      pills.innerHTML = rw.rows
        .map(
          (r) =>
            `<span class="repo-pill"><span>${r.label}</span><span class="repo-pill-x">${formatRatio(r.speedupWall)}×</span></span>`
        )
        .join("");
    }
  }

  // =========================================================================
  // 10. Launch Film Modal (auto-upgrades if ./launch.mp4 exists)
  // =========================================================================
  function initVideoModal() {
    const modal = document.getElementById("video-modal");
    const trigger = document.getElementById("video-trigger");
    const closeBtn = document.getElementById("video-close");
    const stage = document.getElementById("video-stage");
    if (!modal || !trigger) return;

    let checkedMp4 = false;

    async function openModal() {
      AudioEngine.playPop(1);
      modal.hidden = false;
      document.body.style.overflow = "hidden";

      if (!checkedMp4 && stage) {
        checkedMp4 = true;
        try {
          const res = await fetch("./launch.mp4", { method: "HEAD" });
          if (res.ok) {
            stage.innerHTML = `<video src="./launch.mp4" controls autoplay playsinline></video>`;
          }
        } catch {
          // Keep clean in-production placeholder until launch.mp4 is dropped in
        }
      }
    }

    function closeModal() {
      modal.hidden = true;
      document.body.style.overflow = "";
      const vid = stage?.querySelector("video");
      if (vid) vid.pause();
    }

    trigger.addEventListener("click", openModal);
    closeBtn?.addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !modal.hidden) closeModal();
    });
  }

  // =========================================================================
  // 11. Blood-style Global Keyboard Navigation (← → tabs, j/k bands, 0-6, m, g, ?)
  // =========================================================================
  function initKeyboardNav() {
    const getSections = () =>
      Array.from(document.querySelectorAll(".wide-main > .hero, .wide-main > .band"));

    const hasTabs = (sec) => {
      const tl = sec?.querySelector('[role="tablist"]');
      return Boolean(tl && tl.querySelectorAll('[role="tab"]').length >= 2);
    };

    const isVisible = (sec) => {
      const r = sec.getBoundingClientRect();
      return r.bottom > 40 && r.top < window.innerHeight - 40;
    };

    let kbIndex = null;
    let kbNavAt = 0;
    let lastClickedSec = null;

    function setKbActive(sections, idx) {
      for (let i = 0; i < sections.length; i++) {
        if (i === idx) sections[i].setAttribute("data-kb-active", "true");
        else sections[i].removeAttribute("data-kb-active");
      }
      kbIndex = idx;
      if (idx !== null) kbNavAt = performance.now();
    }

    function clearKbActive() {
      if (kbIndex !== null) setKbActive(getSections(), null);
    }

    // Matches blood-lang.org's smart section picker:
    // focused tab's band -> kb-active band -> last-clicked band -> nearest band at 35% viewport
    function pickSectionForTabs(sections) {
      const activeEl = document.activeElement;
      if (activeEl?.getAttribute("role") === "tab") {
        const owner = activeEl.closest(".hero, .band");
        if (owner && isVisible(owner) && hasTabs(owner)) {
          return sections.indexOf(owner);
        }
      }
      if (
        kbIndex !== null &&
        kbIndex < sections.length &&
        (isVisible(sections[kbIndex]) || performance.now() - kbNavAt < 1200) &&
        hasTabs(sections[kbIndex])
      ) {
        return kbIndex;
      }
      if (lastClickedSec && isVisible(lastClickedSec) && hasTabs(lastClickedSec)) {
        return sections.indexOf(lastClickedSec);
      }

      // Favor #bench if it's comfortably in the top viewport
      const firstBand = sections.findIndex((s) => s.classList.contains("band-first"));
      if (firstBand >= 0) {
        const r = sections[firstBand].getBoundingClientRect();
        if (r.top < window.innerHeight * 0.72 && r.bottom > 120) return firstBand;
      }

      const anchorY = Math.min(window.innerHeight * 0.35, 280);
      let best = -1;
      let bestDist = Infinity;
      let fallback = -1;
      for (let i = 0; i < sections.length; i++) {
        if (!hasTabs(sections[i])) continue;
        if (fallback < 0) fallback = i;
        const r = sections[i].getBoundingClientRect();
        if (r.bottom > 40 && r.top < window.innerHeight - 40) {
          const dist =
            r.top <= anchorY && r.bottom >= anchorY
              ? 0
              : Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
          if (dist < bestDist) {
            bestDist = dist;
            best = i;
          }
        }
      }
      return best >= 0 ? best : fallback;
    }

    function pickCurrentSection(sections) {
      if (
        kbIndex !== null &&
        kbIndex < sections.length &&
        (isVisible(sections[kbIndex]) || performance.now() - kbNavAt < 1200)
      ) {
        return kbIndex;
      }
      if (window.scrollY < 80) return 0;
      const anchorY = Math.min(window.innerHeight * 0.32, 240);
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < sections.length; i++) {
        const r = sections[i].getBoundingClientRect();
        const dist =
          r.top <= anchorY && r.bottom >= anchorY
            ? 0
            : Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
      return best;
    }

    function scrollToSection(sections, idx, dir = 1) {
      if (idx < 0 || idx >= sections.length) return;
      document.documentElement.dataset.kbUsed = "1";
      setKbActive(sections, idx);
      AudioEngine.playPop(dir);
      const sec = sections[idx];
      if (idx === 0) {
        window.scrollTo({ top: 0, behavior: REDUCED_MOTION ? "auto" : "smooth" });
      } else {
        const top = Math.max(0, window.scrollY + sec.getBoundingClientRect().top - 42);
        window.scrollTo({ top, behavior: REDUCED_MOTION ? "auto" : "smooth" });
      }
    }

    function stepTabInSection(sections, idx, delta) {
      if (idx < 0 || idx >= sections.length) return false;
      const sec = sections[idx];
      const tl = sec.querySelector('[role="tablist"]');
      const tabs = tl ? Array.from(tl.querySelectorAll('[role="tab"]')) : [];
      if (tabs.length < 2) return false;

      const cur = Math.max(0, tabs.findIndex((t) => t.getAttribute("aria-selected") === "true"));
      const next = (cur + delta + tabs.length) % tabs.length;

      document.documentElement.dataset.kbUsed = "1";
      setKbActive(sections, idx);

      const wasFocusedTab = document.activeElement?.getAttribute("role") === "tab";
      tabs[next].click();
      if (wasFocusedTab) {
        tabs[next].focus({ preventScroll: true });
      }

      const r = sec.getBoundingClientRect();
      if (r.bottom < 80 || r.top > window.innerHeight - 80) {
        const top = idx === 0 ? 0 : Math.max(0, window.scrollY + r.top - 42);
        window.scrollTo({ top, behavior: REDUCED_MOTION ? "auto" : "smooth" });
      }
      return true;
    }

    // Shortcuts modal (?)
    const kbdModal = document.getElementById("kbd-modal");
    const kbdBtn = document.getElementById("kbd-help-btn");
    const kbdClose = document.getElementById("kbd-close");

    function toggleKbdModal(force) {
      if (!kbdModal) return;
      const show = typeof force === "boolean" ? force : kbdModal.hidden;
      kbdModal.hidden = !show;
      document.body.style.overflow = show ? "hidden" : "";
      if (show) AudioEngine.playPop(1);
    }

    kbdBtn?.addEventListener("click", () => toggleKbdModal(true));
    kbdClose?.addEventListener("click", () => toggleKbdModal(false));
    kbdModal?.addEventListener("click", (e) => {
      if (e.target === kbdModal) toggleKbdModal(false);
    });

    // Roving tabindex on tablists for clean native Tab + Arrow accessibility
    document.querySelectorAll('[role="tablist"]').forEach((tl) => {
      const updateRoving = () => {
        tl.querySelectorAll('[role="tab"]').forEach((t) => {
          t.tabIndex = t.getAttribute("aria-selected") === "true" ? 0 : -1;
        });
      };
      updateRoving();
      tl.addEventListener("click", () => requestAnimationFrame(updateRoving));
    });

    window.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "Escape") {
        if (kbdModal && !kbdModal.hidden) {
          e.preventDefault();
          toggleKbdModal(false);
          return;
        }
        clearKbActive();
        return;
      }

      // Don't hijack navigation while a modal is open
      const videoOpen = !document.getElementById("video-modal")?.hidden;
      const kbdOpen = kbdModal && !kbdModal.hidden;
      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        if (!videoOpen) {
          e.preventDefault();
          toggleKbdModal();
        }
        return;
      }
      if (videoOpen || kbdOpen) return;

      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        AudioEngine.toggleMute();
        return;
      }
      if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        AudioEngine.toggleGroove();
        return;
      }

      const sections = getSections();

      // Blood's signature global ← / → tab stepper
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const delta = e.key === "ArrowRight" ? 1 : -1;
        const idx = pickSectionForTabs(sections);
        if (idx >= 0 && stepTabInSection(sections, idx, delta)) {
          e.preventDefault();
        }
        return;
      }

      // Section-to-section jumping: ArrowDown / ArrowUp (and j / k)
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        const cur = pickCurrentSection(sections);
        const next = Math.min(sections.length - 1, cur + 1);
        if (next !== cur || kbIndex === null) {
          scrollToSection(sections, next, 1);
        }
        return;
      }
      if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        const cur = pickCurrentSection(sections);
        const prev = Math.max(0, cur - 1);
        if (prev !== cur || kbIndex === null) {
          scrollToSection(sections, prev, -1);
        }
        return;
      }

      // Direct section jump 0 (hero) .. 6 (bands 1..6)
      if (!e.shiftKey && e.key >= "0" && e.key <= "6") {
        const idx = Number(e.key);
        if (idx < sections.length) {
          e.preventDefault();
          scrollToSection(sections, idx, idx >= (kbIndex ?? 0) ? 1 : -1);
        }
        return;
      }

      // Quick benchmark metric toggles (w = wall, c = cpu, r = ram)
      const metricMap = { w: "wallMs", c: "cpuMs", r: "rssMiB" };
      const metricTarget = metricMap[e.key.toLowerCase()];
      if (metricTarget && !e.shiftKey) {
        const btn = document.querySelector(`#metric-switch button[data-metric="${metricTarget}"]`);
        const sw = document.getElementById("metric-switch");
        if (btn && sw && sw.style.display !== "none" && btn.style.display !== "none") {
          e.preventDefault();
          btn.click();
          const benchIdx = sections.findIndex((s) => s.id === "bench");
          if (benchIdx >= 0) setKbActive(sections, benchIdx);
        }
      }
    });

    // Clear keyboard spotlight on wheel/touch; remember clicked section for ←/→
    window.addEventListener("wheel", clearKbActive, { passive: true });
    window.addEventListener("touchstart", clearKbActive, { passive: true });
    window.addEventListener(
      "pointerdown",
      (e) => {
        const sec = e.target instanceof Element ? e.target.closest(".hero, .band") : null;
        if (sec && hasTabs(sec)) lastClickedSec = sec;
        clearKbActive();
      },
      { passive: true }
    );
  }

  // Boot
  hydrateMeta();
  initInkField();
  initQuickstart();
  initBenchmarks();
  initMemoryBlocks();
  initLibraries();
  initTerminal();
  initBloodCode();
  initScoreboard();
  initVideoModal();
  initKeyboardNav();
})();
