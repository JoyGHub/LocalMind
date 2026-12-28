import { Component, Element, h, Prop, State, Watch } from '@stencil/core';
import type { Model3DAttachment } from '../../../types/interfaces';
import { settingsState } from '../../../services/settings.service';
import { getActiveEffectiveTheme } from '../../../services/theme.service';
import { formatBytes } from '../../../utils/utils';

const BACKEND_BASE_URL = 'http://localhost:5000';
const OPEN_IN_SLICER_API_URL = `${BACKEND_BASE_URL}/api/printing/open-in-slicer`;

const MODEL_MIME_MAP: Record<string, string> = {
  stl: 'model/stl',
  '3mf': 'model/3mf',
  obj: 'model/obj',
  glb: 'model/gltf-binary',
};

function resolveModelUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/')) {
    return `${BACKEND_BASE_URL}${trimmed}`;
  }
  return trimmed;
}

@Component({
  tag: 'localmind-model-3d-card',
  styleUrl: 'localmind-model-3d-card.css',
  shadow: true,
})
export class LocalMindModel3DCard {
  @Element() el!: HTMLElement;
  @Prop() model!: Model3DAttachment;

  @State() loading = true;
  @State() errorMessage = '';
  @State() wireframe = false;
  @State() busyDownload = false;
  @State() busyOpenSlicer = false;
  @State() slicerFeedback = '';
  @State() slicerFeedbackOk = false;

  slicerFeedbackTimer?: ReturnType<typeof setTimeout>;

  private canvasHostEl?: HTMLDivElement;
  private abortController?: AbortController;
  private loadToken = 0;

  private renderer?: any;
  private scene?: any;
  private camera?: any;
  private controls?: any;
  private gridHelper?: any;
  private gridSize = 100;
  private loadedMaterials: any[] = [];
  private resizeObserver?: ResizeObserver;
  private themeObserver?: MutationObserver;
  private animationFrameId?: number;
  private initialCamPos?: { x: number; y: number; z: number };
  private initialTarget?: { x: number; y: number; z: number };
  private threeModule?: any;

  componentDidLoad() {
    this.observeThemeChanges();
    void this.initViewer();
  }

  disconnectedCallback() {
    this.themeObserver?.disconnect();
    this.themeObserver = undefined;
    if (this.slicerFeedbackTimer !== undefined) {
      clearTimeout(this.slicerFeedbackTimer);
      this.slicerFeedbackTimer = undefined;
    }
    this.disposeViewer();
  }

  @Watch('model')
  handleModelChange(next?: Model3DAttachment, prev?: Model3DAttachment) {
    if (next?.url !== prev?.url) {
      this.disposeViewer();
      this.errorMessage = '';
      void this.initViewer();
    }
  }

  private getThemeColors() {
    const isDark = getActiveEffectiveTheme() === 'dark';
    let bgCss = '';
    if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
      bgCss = getComputedStyle(this.el).getPropertyValue('--lm-settings-nested-bg').trim();
    }
    return {
      isDark,
      background: bgCss || (isDark ? '#252423' : '#f5f4f2'),
      gridCenter: isDark ? 0x57534e : 0xa8a29e,
      gridLines: isDark ? 0x3a3836 : 0xe5e3df,
    };
  }

  private applySceneTheme() {
    const THREE = this.threeModule;
    if (!THREE || !this.scene) return;
    const theme = this.getThemeColors();
    this.scene.background = new THREE.Color(theme.background);

    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.disposeObject3D(this.gridHelper);
      this.gridHelper = undefined;
    }
    const grid = new THREE.GridHelper(this.gridSize, 20, theme.gridCenter, theme.gridLines);
    this.scene.add(grid);
    this.gridHelper = grid;
  }

  private observeThemeChanges() {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    this.themeObserver?.disconnect();
    this.themeObserver = new MutationObserver(() => {
      this.applySceneTheme();
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
  }

  private disposeObject3D(root: any) {
    if (!root) return;
    root.traverse((obj: any) => {
      if (obj.geometry && typeof obj.geometry.dispose === 'function') {
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const mat of mats) {
        if (!mat) continue;
        for (const value of Object.values(mat)) {
          if (value && typeof (value as any).dispose === 'function' && (value as any).isTexture) {
            (value as any).dispose();
          }
        }
        if (typeof mat.dispose === 'function') {
          mat.dispose();
        }
      }
    });
  }

  private disposeViewer() {
    this.loadToken++;
    this.abortController?.abort();
    this.abortController = undefined;

    if (this.animationFrameId !== undefined) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = undefined;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;

    if (this.controls && typeof this.controls.dispose === 'function') {
      this.controls.dispose();
    }
    this.controls = undefined;

    if (this.scene) {
      this.disposeObject3D(this.scene);
    }
    this.scene = undefined;
    this.gridHelper = undefined;
    this.loadedMaterials = [];
    this.camera = undefined;

    if (this.renderer) {
      try {
        this.renderer.dispose();
        if (typeof this.renderer.forceContextLoss === 'function') {
          this.renderer.forceContextLoss();
        }
      } catch {
        // Ignore disposal errors when WebGL context is already lost.
      }
      this.renderer = undefined;
    }

    if (this.canvasHostEl) {
      this.canvasHostEl.innerHTML = '';
    }
  }

  private handleResetView = () => {
    if (!this.camera || !this.controls || !this.initialCamPos || !this.initialTarget) return;
    this.camera.position.set(this.initialCamPos.x, this.initialCamPos.y, this.initialCamPos.z);
    this.controls.target.set(this.initialTarget.x, this.initialTarget.y, this.initialTarget.z);
    this.controls.update();
  };

  private handleToggleWireframe = () => {
    this.wireframe = !this.wireframe;
    for (const mat of this.loadedMaterials) {
      if ('wireframe' in mat) {
        mat.wireframe = this.wireframe;
        mat.needsUpdate = true;
      }
    }
  };

  handleOpenInSlicer = async () => {
    const fileRef = this.model?.storedFileName;
    if (!fileRef || this.busyOpenSlicer) return;
    this.busyOpenSlicer = true;
    this.slicerFeedback = '';
    if (this.slicerFeedbackTimer !== undefined) {
      clearTimeout(this.slicerFeedbackTimer);
      this.slicerFeedbackTimer = undefined;
    }
    try {
      const response = await fetch(OPEN_IN_SLICER_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_ref: fileRef,
          slicer_id: settingsState.printingSlicerId || undefined,
          custom_path: settingsState.printingSlicerPath || undefined,
          flatpak_app_id: settingsState.printingSlicerFlatpakId || undefined,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        this.slicerFeedbackOk = false;
        this.slicerFeedback = data?.error || 'No desktop slicer detected. Configure one in Settings -> 3D Printing.';
        return;
      }
      this.slicerFeedbackOk = true;
      this.slicerFeedback = `Opened in ${data.slicerName || 'slicer'}.`;
      this.slicerFeedbackTimer = setTimeout(() => {
        this.slicerFeedback = '';
        this.slicerFeedbackTimer = undefined;
      }, 3500);
    } catch (error: any) {
      this.slicerFeedbackOk = false;
      this.slicerFeedback = error?.message || 'Unable to launch desktop slicer.';
    } finally {
      this.busyOpenSlicer = false;
    }
  };

  private handleDownload = async () => {
    if (!this.model?.url || this.busyDownload) return;
    this.busyDownload = true;
    try {
      const url = resolveModelUrl(this.model.url);
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to download 3D model (HTTP ${response.status}).`);
      }
      const buffer = await response.arrayBuffer();
      const ext = (this.model.extension || 'stl').toLowerCase();
      const mime = MODEL_MIME_MAP[ext] || 'application/octet-stream';
      const blob = new Blob([buffer], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = this.model.name || `model.${ext}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      }
    } catch (error: any) {
      this.errorMessage = error?.message || 'Unable to download 3D file.';
    } finally {
      this.busyDownload = false;
    }
  };

  private async loadModelObject(THREE: any, ext: string, buffer: ArrayBuffer): Promise<any> {
    if (ext === 'stl') {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const geometry = new STLLoader().parse(buffer);
      geometry.computeVertexNormals();
      const material = new THREE.MeshStandardMaterial({
        color: 0x6366f1,
        metalness: 0.15,
        roughness: 0.55,
        wireframe: this.wireframe,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.x = -Math.PI / 2; // STL is conventionally Z-up
      return mesh;
    }

    if (ext === '3mf') {
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
      const group = new ThreeMFLoader().parse(buffer);
      group.rotation.x = -Math.PI / 2; // 3MF is Z-up
      return group;
    }

    if (ext === 'obj') {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      const text = new TextDecoder('utf-8').decode(buffer);
      const group = new OBJLoader().parse(text);
      const fallbackMaterial = new THREE.MeshStandardMaterial({
        color: 0x6366f1,
        metalness: 0.12,
        roughness: 0.6,
        wireframe: this.wireframe,
      });
      group.traverse((child: any) => {
        if (child.isMesh && !child.material) {
          child.material = fallbackMaterial;
        }
      });
      return group;
    }

    if (ext === 'glb') {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      return new Promise((resolve, reject) => {
        new GLTFLoader().parse(
          buffer,
          '',
          (gltf: any) => resolve(gltf.scene),
          (err: any) => reject(err instanceof Error ? err : new Error('Failed to parse GLB model.')),
        );
      });
    }

    throw new Error(`Unsupported 3D preview format: .${ext}`);
  }

  private async initViewer() {
    if (!this.model?.url) {
      this.loading = false;
      this.errorMessage = '3D model file URL is missing.';
      return;
    }

    const token = ++this.loadToken;
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    this.loading = true;
    this.errorMessage = '';

    try {
      const url = resolveModelUrl(this.model.url);
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`Could not load 3D model (HTTP ${response.status}).`);
      }
      const buffer = await response.arrayBuffer();
      if (token !== this.loadToken) return;

      const THREE = await import('three');
      const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
      if (token !== this.loadToken) return;
      this.threeModule = THREE;

      let host = this.canvasHostEl;
      if (!host) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (token !== this.loadToken) return;
        host = this.canvasHostEl;
      }
      if (!host) {
        throw new Error('Preview container is not ready.');
      }

      const canvas = document.createElement('canvas');
      canvas.className = 'viewer-canvas';
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) {
        throw new Error('WebGL is unavailable in this browser. You can still download the 3D file.');
      }

      const ext = (this.model.extension || this.model.name?.split('.').pop() || 'stl').toLowerCase();
      const rootObj = await this.loadModelObject(THREE, ext, buffer);
      if (token !== this.loadToken) {
        this.disposeObject3D(rootObj);
        return;
      }

      const materials: any[] = [];
      rootObj.traverse((child: any) => {
        if (!child.isMesh) return;
        const mats = Array.isArray(child.material) ? child.material : child.material ? [child.material] : [];
        for (const m of mats) {
          if (m && !materials.includes(m)) {
            if ('wireframe' in m) m.wireframe = this.wireframe;
            materials.push(m);
          }
        }
      });
      this.loadedMaterials = materials;

      const box = new THREE.Box3().setFromObject(rootObj);
      if (box.isEmpty()) {
        this.disposeObject3D(rootObj);
        throw new Error('The 3D model contains no renderable geometry.');
      }
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      rootObj.position.x -= center.x;
      rootObj.position.z -= center.z;
      rootObj.position.y -= box.min.y;

      const scene = new THREE.Scene();
      scene.add(rootObj);

      const maxDim = Math.max(size.x, size.y, size.z, 1);
      this.gridSize = Math.max(100, Math.ceil((maxDim * 2.2) / 10) * 10);
      this.scene = scene;
      this.applySceneTheme();

      const ambient = new THREE.AmbientLight(0xffffff, 0.7);
      scene.add(ambient);

      const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
      keyLight.position.set(maxDim * 1.4, maxDim * 2.0, maxDim * 1.6);
      scene.add(keyLight);

      const fillLight = new THREE.DirectionalLight(0xd4d0ca, 0.45);
      fillLight.position.set(-maxDim * 1.5, maxDim * 0.9, -maxDim * 1.2);
      scene.add(fillLight);

      const width = Math.max(220, host.clientWidth || 360);
      const height = Math.max(220, host.clientHeight || 360);

      const camera = new THREE.PerspectiveCamera(42, width / height, maxDim * 0.005, maxDim * 50);
      const dist = maxDim * 1.75;
      const targetY = size.y * 0.45;
      camera.position.set(dist * 0.85, Math.max(targetY + dist * 0.45, dist * 0.55), dist * 0.95);

      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;

      host.innerHTML = '';
      host.appendChild(canvas);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.target.set(0, targetY, 0);
      controls.update();

      this.camera = camera;
      this.renderer = renderer;
      this.controls = controls;
      this.initialCamPos = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
      this.initialTarget = { x: 0, y: targetY, z: 0 };

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(entries => {
          const rect = entries[0]?.contentRect;
          if (!rect || !this.renderer || !this.camera) return;
          const w = Math.max(100, Math.floor(rect.width));
          const h = Math.max(100, Math.floor(rect.height));
          this.camera.aspect = w / h;
          this.camera.updateProjectionMatrix();
          this.renderer.setSize(w, h, false);
        });
        this.resizeObserver.observe(host);
      }

      const animate = () => {
        if (token !== this.loadToken || !this.renderer || !this.scene || !this.camera) return;
        this.animationFrameId = requestAnimationFrame(animate);
        this.controls?.update();
        this.renderer.render(this.scene, this.camera);
      };
      this.loading = false;
      animate();
    } catch (error: any) {
      if (error?.name === 'AbortError' || token !== this.loadToken) return;
      this.loading = false;
      this.errorMessage = error?.message || 'Unable to render 3D preview.';
    }
  }

  private formatMetaLine(): string {
    const parts: string[] = [(this.model.extension || 'STL').toUpperCase()];
    if (this.model.mode) {
      parts.push(this.model.mode);
    }
    if (this.model.size) {
      parts.push(this.model.size);
    } else if (typeof this.model.sizeBytes === 'number' && this.model.sizeBytes > 0) {
      parts.push(formatBytes(this.model.sizeBytes));
    }
    if (typeof this.model.triangleCount === 'number' && this.model.triangleCount > 0) {
      parts.push(`${this.model.triangleCount.toLocaleString('en-US')} tris`);
    }
    return parts.join(' · ');
  }

  renderBadges() {
    const badges: any[] = [];
    if (this.model.dimensionsMm) {
      const { x, y, z } = this.model.dimensionsMm;
      badges.push(
        <span class="metric-pill" key="dims">
          {x} × {y} × {z} mm
        </span>,
      );
    }
    if (typeof this.model.isWatertight === 'boolean') {
      badges.push(
        <span
          class={{ 'metric-pill': true, 'is-ok': this.model.isWatertight, 'is-warn': !this.model.isWatertight }}
          key="watertight"
        >
          {this.model.isWatertight ? 'Watertight' : 'Non-watertight'}
        </span>,
      );
    }
    if (typeof this.model.fitsBuildVolume === 'boolean') {
      badges.push(
        <span
          class={{
            'metric-pill': true,
            'is-ok': this.model.fitsBuildVolume,
            'is-warn': !this.model.fitsBuildVolume,
          }}
          key="fit"
        >
          {this.model.fitsBuildVolume
            ? 'Fits build plate'
            : this.model.fitsRotatedZ90
              ? 'Fits rotated 90°'
              : 'Exceeds build volume'}
        </span>,
      );
    }
    if (this.model.estimatedWeightGrams) {
      const label = this.model.filamentName ? ` ${this.model.filamentName}` : '';
      badges.push(
        <span class="metric-pill" key="weight" title={`Solid: ${this.model.estimatedWeightGrams.solid} g`}>
          ~{this.model.estimatedWeightGrams.typicalPrint} g{label}
        </span>,
      );
    }
    if (badges.length === 0) return null;
    return <div class="model-badges">{badges}</div>;
  }

  render() {
    if (!this.model) return null;
    const extLabel = (this.model.extension || 'STL').toUpperCase();

    return (
      <section class="model-3d-card" aria-label={this.model.name || '3D model'}>
        <div class="model-header">
          <div class="model-title-group">
            <div class="model-icon-badge" aria-hidden="true">
              <sl-icon name="box"></sl-icon>
            </div>
            <div class="model-meta">
              <h3 class="model-name" title={this.model.name}>
                {this.model.name || `model.${extLabel.toLowerCase()}`}
              </h3>
              <span class="model-subtitle">{this.formatMetaLine()}</span>
            </div>
          </div>

          <div class="model-actions">
            {!this.errorMessage && (
              [
                <sl-tooltip content="Toggle wireframe" placement="top">
                  <button
                    class={{ 'model-action-button': true, 'is-active': this.wireframe }}
                    type="button"
                    aria-label="Toggle wireframe"
                    onClick={this.handleToggleWireframe}
                  >
                    <sl-icon name="grid-3x3"></sl-icon>
                  </button>
                </sl-tooltip>,
                <sl-tooltip content="Reset view" placement="top">
                  <button
                    class="model-action-button"
                    type="button"
                    aria-label="Reset camera view"
                    onClick={this.handleResetView}
                  >
                    <sl-icon name="arrow-counterclockwise"></sl-icon>
                  </button>
                </sl-tooltip>,
              ]
            )}
            {settingsState.printingEnabled && this.model.storedFileName && (
              <sl-tooltip content="Open in Slicer" placement="top">
                <button
                  class="model-action-button"
                  type="button"
                  aria-label="Open in Slicer"
                  disabled={this.busyOpenSlicer}
                  onClick={this.handleOpenInSlicer}
                >
                  <sl-icon name="box-arrow-up-right"></sl-icon>
                </button>
              </sl-tooltip>
            )}
            <sl-tooltip content={`Download ${extLabel}`} placement="top">
              <button
                class="model-action-button"
                type="button"
                aria-label={`Download ${this.model.name || '3D model'}`}
                disabled={this.busyDownload}
                onClick={this.handleDownload}
              >
                <sl-icon name="download"></sl-icon>
              </button>
            </sl-tooltip>
          </div>
        </div>

        {this.renderBadges()}

        {this.slicerFeedback && (
          <div
            class={{ 'slicer-feedback': true, 'is-ok': this.slicerFeedbackOk, 'is-error': !this.slicerFeedbackOk }}
            role={this.slicerFeedbackOk ? 'status' : 'alert'}
          >
            <sl-icon name={this.slicerFeedbackOk ? 'check-circle-fill' : 'exclamation-circle'} aria-hidden="true"></sl-icon>
            <span>{this.slicerFeedback}</span>
          </div>
        )}

        <div class="viewer-stage">
          <div class="viewer-canvas-host" ref={el => (this.canvasHostEl = el as HTMLDivElement | undefined)}></div>
          {this.loading && (
            <div class="viewer-overlay">
              <sl-spinner></sl-spinner>
              <span>Loading {extLabel} preview…</span>
            </div>
          )}
          {this.errorMessage && (
            <div class="viewer-overlay is-error">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
              <span>{this.errorMessage}</span>
            </div>
          )}
        </div>
      </section>
    );
  }
}
