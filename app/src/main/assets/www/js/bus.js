/* JBus: the "signal bus" the faces read (what backtalk's .voice_* files were). */
(function () {
  "use strict";
  var J = window.J;
  var FACES = [
    { id: "board",  title: "The Circuit Board", tagline: "A living PCB. Pulses stream the traces from the center chip; double-tap flies the cinematic camera through it." },
    { id: "radial", title: "The Radial", tagline: "An 80-bar starburst around a living particle orb that detonates from the core with every syllable." },
    { id: "rain",   title: "Face in the Code", tagline: "Matrix rain, until the agent speaks and a face surfaces inside the glyphs." },
    { id: "neural", title: "Neural Core", tagline: "A constellation brain: nine labeled color islands, a white crescent, traveling thought-pulses." },
    { id: "jarvis", title: "JARVIS Globe", tagline: "The 3D particle hologram from the JARVIS side of the repo — the original 3D model look, floating in light." },
    { id: "jarvisled", title: "JARVIS (LED)", tagline: "The Roamies hero: a globe of glowing LED dots with a lit heart that ripples with the voice and sweeps while thinking." },
    { id: "anime", title: "AI Girl", tagline: "A pixel hologram with twin tails that sway, eyes that follow your finger, and a mouth that moves with the real voice." },
    { id: "sarah", title: "Sarah", tagline: "Long hair, a tucked side, a stud earring — a calm pixel companion that looks where you point." },
    { id: "adrian", title: "Adrian", tagline: "The quiff-and-moustache pixel agent: blinks, bounces, and reacts to the conversation." },
    { id: "rita", title: "Rita X", tagline: "Cat-eye glasses, swept waves and a blazer — a sharp pixel agent for serious work." },
    { id: "ultren", title: "Ultren", tagline: "A chrome war-machine skull with slit eyes and a crest: the Ultron-style option." },
    { id: "glayos", title: "GlayOS", tagline: "The GlazeOS / GlayOS machine face — another agent personality from the Roamies crew." },
  ];
  var t0 = performance.now();
  window.JBus = {
    FACES: FACES,
    state: "idle",          // idle | listening | thinking | speaking
    micLevel: 0,
    alert: false,
    snapshot: function () {
      var t = (performance.now() - t0) / 1000;
      var speaking = this.state === "speaking";
      var cadence = speaking
        ? Math.max(0, Math.sin(t * 2.1) * 0.6 + Math.sin(t * 0.9) * 0.5) : 0;
      var samples = new Array(64);
      for (var i = 0; i < 64; i++) {
        var m = 0.3 + 0.7 * Math.abs(Math.sin(i * 0.23 + t * 1.7)) * Math.abs(Math.sin(t * 2.9 + i * 0.05));
        samples[i] = speaking
          ? (Math.sin(i * 0.55 + t * 9) * 0.6 + Math.sin(i * 1.7 - t * 13) * 0.4) * 9000 * (0.15 + 0.85 * cadence) * m
          : 0;
      }
      return { state: this.state, level: speaking ? Math.min(1, cadence) : 0,
               samples: samples, alert: this.alert, loading: false };
    },
    config: function () {
      var s = J.settings.get();
      return { name: s.name || "STONICX", badge: "", face: s.face,
               thinking_sound: true, faces: FACES };
    },
    setState: function (s) {
      if (this.state === s) return;
      this.state = s;
      J.emit("state", s);
    },
  };
})();
