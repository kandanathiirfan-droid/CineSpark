import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createTicketTexture(label: string, accent: string, seatCode: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 224;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 512, 224);
  grad.addColorStop(0, '#170d28');
  grad.addColorStop(0.65, '#221038');
  grad.addColorStop(1, '#120820');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 224);

  // Border frame
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, 492, 204);

  // Subtle gold inner line
  ctx.strokeStyle = 'rgba(244, 196, 78, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(20, 20, 355, 184);

  // Perforation divider
  ctx.setLineDash([7, 7]);
  ctx.strokeStyle = 'rgba(244, 196, 78, 0.72)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(392, 16);
  ctx.lineTo(392, 208);
  ctx.stroke();
  ctx.setLineDash([]);

  // Text
  ctx.fillStyle = '#f4c44e';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('MOVIE MAGIC', 38, 60);

  ctx.fillStyle = '#f8f5ff';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText(label, 38, 112);

  ctx.fillStyle = '#c5badf';
  ctx.font = '18px monospace';
  ctx.fillText(`ADMIT ONE · ${seatCode}`, 38, 156);

  ctx.fillStyle = accent;
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText('DOLBY ATMOS · LASER 4K', 38, 186);

  // Stub barcode
  ctx.fillStyle = '#f8f5ff';
  for (let i = 0; i < 18; i += 1) {
    const h = 4 + ((i * 7) % 5);
    const y = 38 + i * 8;
    ctx.fillRect(422, y, i % 3 === 0 ? 52 : 36, h * 0.65);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFilmStripTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0e0817';
  ctx.fillRect(0, 0, 512, 128);

  // Sprocket holes top & bottom
  ctx.fillStyle = '#2d1c45';
  for (let x = 8; x < 512; x += 28) {
    ctx.fillRect(x, 8, 14, 14);
    ctx.fillRect(x, 106, 14, 14);
  }

  // Glowing film frames
  const frameColors = ['#f02aa6', '#f4c44e', '#7e22ce', '#e11d74'];
  for (let i = 0; i < 4; i += 1) {
    const x = 14 + i * 124;
    const g = ctx.createLinearGradient(x, 28, x + 108, 98);
    g.addColorStop(0, frameColors[i]);
    g.addColorStop(1, '#1a0c2e');
    ctx.fillStyle = g;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(x, 30, 108, 68);
  }
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  return tex;
}

function createReelFlangeGeometry(outerR: number, holeR: number, depth: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, 0, Math.PI * 2, false);

  // Center spindle hole
  const centerHole = new THREE.Path();
  centerHole.absarc(0, 0, holeR, 0, Math.PI * 2, true);
  shape.holes.push(centerHole);

  // 6 cinema reel cutout windows
  const cutoutCount = 6;
  const cutoutOrbit = outerR * 0.56;
  const cutoutR = outerR * 0.19;
  for (let i = 0; i < cutoutCount; i += 1) {
    const angle = (i / cutoutCount) * Math.PI * 2;
    const p = new THREE.Path();
    p.absarc(Math.cos(angle) * cutoutOrbit, Math.sin(angle) * cutoutOrbit, cutoutR, 0, Math.PI * 2, true);
    shape.holes.push(p);
  }

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.035,
    bevelSize: 0.03,
    bevelSegments: 2,
    curveSegments: 36,
  });
  geo.center();
  return geo;
}

export function HeroReelScene() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const isSoftwareGl = detectSoftwareGl();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setFallback(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x07050c, 0);

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 320);
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x07050c, 0.045);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 80);
    camera.position.set(0.4, 0.35, 9.2);

    // Studio environment reflections for gold & dark anodized reel
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmremGenerator.dispose();

    // Three-point + warm/cool cinema lighting
    const hemi = new THREE.HemisphereLight(0xc2b5ff, 0x1b0b24, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe1a6, 2.2);
    keyLight.position.set(5, 6, 6);
    keyLight.castShadow = !isSoftwareGl;
    scene.add(keyLight);

    const magentaRim = new THREE.PointLight(0xf02aa6, 18, 22);
    magentaRim.position.set(-4.5, 2.2, 2.5);
    scene.add(magentaRim);

    const goldRim = new THREE.PointLight(0xf4c44e, 14, 22);
    goldRim.position.set(5.2, -1.8, 3.2);
    scene.add(goldRim);

    // Hero composite rotating 3D film reel group (multi-part)
    const reelGroup = new THREE.Group();
    reelGroup.position.set(1.6, 0.15, -0.4);
    reelGroup.rotation.set(0.24, -0.52, 0.08);
    scene.add(reelGroup);

    const goldMetal = new THREE.MeshStandardMaterial({
      color: 0xe6b94c,
      metalness: 0.92,
      roughness: 0.24,
    });
    const darkMetal = new THREE.MeshStandardMaterial({
      color: 0x221734,
      metalness: 0.78,
      roughness: 0.42,
    });
    const rimMagenta = new THREE.MeshStandardMaterial({
      color: 0xf02aa6,
      emissive: 0xb8177d,
      emissiveIntensity: 0.65,
      metalness: 0.35,
      roughness: 0.3,
    });

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const filmStripTex = createFilmStripTexture();
    filmStripTex.anisotropy = maxAniso;

    const filmMat = new THREE.MeshStandardMaterial({
      map: filmStripTex,
      emissive: 0x5c1147,
      emissiveIntensity: 0.35,
      roughness: 0.32,
      metalness: 0.25,
    });

    const flangeGeo = createReelFlangeGeometry(2.15, 0.36, 0.09);
    const frontFlange = new THREE.Mesh(flangeGeo, goldMetal);
    frontFlange.position.z = 0.48;
    reelGroup.add(frontFlange);

    const backFlange = new THREE.Mesh(flangeGeo, darkMetal);
    backFlange.position.z = -0.48;
    reelGroup.add(backFlange);

    // Outer bevel rings
    const outerRingGeo = new THREE.TorusGeometry(2.18, 0.055, 16, 64);
    const frontRing = new THREE.Mesh(outerRingGeo, rimMagenta);
    frontRing.position.z = 0.52;
    reelGroup.add(frontRing);

    const backRing = new THREE.Mesh(outerRingGeo, goldMetal);
    backRing.position.z = -0.52;
    reelGroup.add(backRing);

    // Hub core + coiled celluloid film roll
    const hubGeo = new THREE.CylinderGeometry(0.46, 0.46, 1.06, 32);
    hubGeo.rotateX(Math.PI / 2);
    const hubMesh = new THREE.Mesh(hubGeo, goldMetal);
    reelGroup.add(hubMesh);

    const filmRollGeo = new THREE.CylinderGeometry(1.62, 1.62, 0.82, 48, 1, true);
    filmRollGeo.rotateX(Math.PI / 2);
    const filmRollMesh = new THREE.Mesh(filmRollGeo, filmMat);
    reelGroup.add(filmRollMesh);

    // Film roll cap bevels
    const rollCapGeo = new THREE.CylinderGeometry(1.61, 1.61, 0.81, 48);
    rollCapGeo.rotateX(Math.PI / 2);
    const rollCap = new THREE.Mesh(rollCapGeo, darkMetal);
    reelGroup.add(rollCap);

    // Spindle bolts around hub (6-part accent)
    const boltGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.12, 12);
    boltGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const bolt = new THREE.Mesh(boltGeo, rimMagenta);
      bolt.position.set(Math.cos(a) * 0.62, Math.sin(a) * 0.62, 0);
      reelGroup.add(bolt);
    }

    // Trailing unspooled film tail curving downward
    const tailCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(1.55, -0.4, 0),
      new THREE.Vector3(2.3, -1.6, 0.4),
      new THREE.Vector3(1.7, -2.9, 1.1),
      new THREE.Vector3(0.4, -3.5, 1.5),
    ]);
    const tailGeo = new THREE.TubeGeometry(tailCurve, 28, 0.06, 8, false);
    const tailMat = new THREE.MeshStandardMaterial({
      color: 0x3b1854,
      emissive: 0xf02aa6,
      emissiveIntensity: 0.25,
      roughness: 0.45,
      metalness: 0.3,
    });
    const tailMesh = new THREE.Mesh(tailGeo, tailMat);
    reelGroup.add(tailMesh);

    // Floating 3D cinema tickets
    const ticketTexList = [
      createTicketTexture('MIDNIGHT', '#f02aa6', 'H4 · GOLD'),
      createTicketTexture('PREMIERE', '#f4c44e', 'I2 · RECL'),
      createTicketTexture('IMAX 3D', '#ff5ac2', 'E6 · GOLD'),
    ];
    ticketTexList.forEach((t) => {
      t.anisotropy = maxAniso;
    });

    const ticketGeo = new THREE.BoxGeometry(2.15, 0.94, 0.04);
    const ticketEdgeMat = new THREE.MeshStandardMaterial({
      color: 0xf4c44e,
      metalness: 0.75,
      roughness: 0.3,
    });

    const tickets: { mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number; baseRot: THREE.Euler }[] = [];
    const ticketConfigs = [
      { pos: new THREE.Vector3(-2.6, 1.35, 0.6), rot: new THREE.Euler(0.22, 0.45, -0.18), phase: 0.2 },
      { pos: new THREE.Vector3(-1.85, -1.55, 1.25), rot: new THREE.Euler(-0.14, 0.32, 0.14), phase: 2.1 },
      { pos: new THREE.Vector3(3.7, 1.65, -1.3), rot: new THREE.Euler(0.18, -0.45, 0.2), phase: 4.0 },
    ];

    ticketConfigs.forEach((cfg, idx) => {
      const faceMat = new THREE.MeshStandardMaterial({
        map: ticketTexList[idx],
        roughness: 0.35,
        metalness: 0.2,
      });
      const mesh = new THREE.Mesh(ticketGeo, [
        ticketEdgeMat,
        ticketEdgeMat,
        ticketEdgeMat,
        ticketEdgeMat,
        faceMat,
        faceMat,
      ]);
      mesh.position.copy(cfg.pos);
      mesh.rotation.copy(cfg.rot);
      scene.add(mesh);
      tickets.push({ mesh, basePos: cfg.pos.clone(), phase: cfg.phase, baseRot: cfg.rot.clone() });
    });

    // Popcorn particles via InstancedMesh
    const popcornCount = 78;
    const kernelGeo = new THREE.IcosahedronGeometry(0.11, 1);
    const kernelMat = new THREE.MeshStandardMaterial({
      color: 0xfce7b2,
      roughness: 0.82,
      metalness: 0.02,
      emissive: 0x3b2606,
      emissiveIntensity: 0.18,
    });
    const popcornMesh = new THREE.InstancedMesh(kernelGeo, kernelMat, popcornCount);
    popcornMesh.frustumCulled = false;

    const popcornData = Array.from({ length: popcornCount }, (_, i) => {
      const seed = (i * 9301 + 49297) % 233280;
      const r1 = seed / 233280;
      const r2 = ((i * 2341 + 1731) % 1000) / 1000;
      const r3 = ((i * 5179 + 893) % 1000) / 1000;
      const c = new THREE.Color().setHSL(0.11 + (r2 - 0.5) * 0.03, 0.72, 0.76 + r3 * 0.14);
      popcornMesh.setColorAt(i, c);
      return {
        x: (r1 - 0.5) * 14,
        y: (r2 - 0.5) * 8.5,
        z: (r3 - 0.5) * 6 - 1.5,
        speedY: 0.18 + r2 * 0.25,
        rotSpeed: 0.5 + r3 * 1.1,
        scale: 0.7 + r1 * 0.75,
        phase: r1 * Math.PI * 2,
      };
    });
    if (popcornMesh.instanceColor) {
      popcornMesh.instanceColor.needsUpdate = true;
    }
    scene.add(popcornMesh);

    // Volumetric spotlight beams
    const beamGeo = new THREE.ConeGeometry(2.8, 12.5, 32, 1, true);
    const magentaBeamMat = new THREE.MeshBasicMaterial({
      color: 0xf02aa6,
      transparent: true,
      opacity: 0.065,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const goldBeamMat = new THREE.MeshBasicMaterial({
      color: 0xf4c44e,
      transparent: true,
      opacity: 0.055,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const beam1 = new THREE.Mesh(beamGeo, magentaBeamMat);
    beam1.position.set(-4.2, 4.4, -2.2);
    beam1.rotation.set(0.15, 0, -0.58);
    scene.add(beam1);

    const beam2 = new THREE.Mesh(beamGeo, goldBeamMat);
    beam2.position.set(5.4, 4.8, -2.5);
    beam2.rotation.set(0.1, 0, 0.5);
    scene.add(beam2);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Reusable math helpers (zero GC inside tick)
    const _dummy = new THREE.Object3D();
    const pointerTarget = { x: 0, y: 0 };
    const pointerCurrent = { x: 0, y: 0 };

    const handlePointerMove = (e: PointerEvent) => {
      pointerTarget.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerTarget.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });

    const handleResize = () => {
      if (!container) return;
      const w = Math.max(container.clientWidth, 320);
      const h = Math.max(container.clientHeight, 320);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setFallback(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    let disposed = false;
    let frameId = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function updateScene(dt: number) {
      elapsed += dt;
      pointerCurrent.x = THREE.MathUtils.damp(pointerCurrent.x, pointerTarget.x, 3.2, dt);
      pointerCurrent.y = THREE.MathUtils.damp(pointerCurrent.y, pointerTarget.y, 3.2, dt);

      // Reel continuous cinematic rotation
      if (!prefersReduced) {
        reelGroup.rotation.z -= dt * 0.42;
      }
      reelGroup.rotation.y = -0.52 + pointerCurrent.x * 0.18;
      reelGroup.rotation.x = 0.24 + pointerCurrent.y * 0.12;

      // Floating tickets gentle bob
      for (let i = 0; i < tickets.length; i += 1) {
        const t = tickets[i];
        t.mesh.position.y = t.basePos.y + Math.sin(elapsed * 0.9 + t.phase) * 0.24;
        t.mesh.rotation.y = t.baseRot.y + Math.sin(elapsed * 0.55 + t.phase) * 0.18 + pointerCurrent.x * 0.12;
        t.mesh.rotation.z = t.baseRot.z + Math.cos(elapsed * 0.65 + t.phase) * 0.06;
      }

      // Popcorn particles rising & tumbling
      for (let i = 0; i < popcornCount; i += 1) {
        const p = popcornData[i];
        const yWrapped = ((((p.y + elapsed * p.speedY) + 4.5) % 9) + 9) % 9 - 4.5;
        const xDrift = p.x + Math.sin(elapsed * 0.5 + p.phase) * 0.28;
        _dummy.position.set(xDrift, yWrapped, p.z);
        _dummy.rotation.set(
          elapsed * p.rotSpeed + p.phase,
          elapsed * p.rotSpeed * 0.8 + p.phase,
          p.phase
        );
        _dummy.scale.set(p.scale * 1.15, p.scale * 0.85, p.scale);
        _dummy.updateMatrix();
        popcornMesh.setMatrixAt(i, _dummy.matrix);
      }
      popcornMesh.instanceMatrix.needsUpdate = true;

      // Gentle spotlight sweep
      beam1.rotation.z = -0.58 + Math.sin(elapsed * 0.45) * 0.11;
      beam2.rotation.z = 0.5 + Math.cos(elapsed * 0.38) * 0.11;

      camera.position.x = 0.4 + pointerCurrent.x * 0.42;
      camera.position.y = 0.35 - pointerCurrent.y * 0.26;
      camera.lookAt(0.4, 0.1, 0);
    }

    // Initial render
    updateScene(0.016);
    renderer.render(scene, camera);

    if (!prefersReduced) {
      const tick = () => {
        if (disposed) return;
        const now = performance.now();
        const dt = Math.min(0.06, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        updateScene(dt);
        renderer.render(scene, camera);
        if (isSoftwareGl) afterDraw(tick);
        else frameId = requestAnimationFrame(tick);
      };
      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);

      flangeGeo.dispose();
      outerRingGeo.dispose();
      hubGeo.dispose();
      filmRollGeo.dispose();
      rollCapGeo.dispose();
      boltGeo.dispose();
      tailGeo.dispose();
      ticketGeo.dispose();
      kernelGeo.dispose();
      beamGeo.dispose();

      goldMetal.dispose();
      darkMetal.dispose();
      rimMagenta.dispose();
      filmMat.dispose();
      tailMat.dispose();
      ticketEdgeMat.dispose();
      kernelMat.dispose();
      magentaBeamMat.dispose();
      goldBeamMat.dispose();
      filmStripTex.dispose();
      ticketTexList.forEach((t) => t.dispose());
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (fallback) {
    return (
      <div
        aria-hidden="true"
        className="absolute inset-0 overflow-hidden bg-[radial-gradient(ellipse_at_70%_40%,rgba(240,42,166,0.22),rgba(19,10,36,0.85)_55%,#07050c_100%)]"
      />
    );
  }

  return <div ref={mountRef} aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none" />;
}
