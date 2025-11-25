
import * as THREE from 'three';
import { Jelly } from './Jelly';
import { Target, ResourceType, TargetType, UpdateCallbacks, TargetScreenData, JellyRole, CharacterConfig, ElementalType, JellyInitialStats, MonsterTier, InventoryItem } from './types';
import { AudioManager } from './AudioManager';
import { getTypeEffectiveness } from './characterData';
import { Network } from './Network';

interface Effect {
    mesh: THREE.Object3D;
    startTime: number;
    duration: number;
    removeOnComplete?: boolean;
    update: (deltaTime: number, elapsedTime: number) => void;
}

interface Projectile {
    mesh: THREE.Object3D;
    target: Target;
    speed: number;
    damage: number;
    bouncesLeft: number;
    hitTargets: number[];
    type: ElementalType;
}

// ============================================================================
// INTERPOLATION BUFFER - AAA-quality network smoothing
// ============================================================================

interface PositionSnapshot {
    x: number;
    z: number;
    velocityX: number;
    velocityZ: number;
    timestamp: number;
    state?: string;
    targetId?: string;
    targetX?: number;
    targetZ?: number;
}

interface EntityInterpolationState {
    buffer: PositionSnapshot[];
    renderX: number;
    renderZ: number;
    // Dead reckoning correction
    correctionStartX?: number;
    correctionStartZ?: number;
    correctionTargetX?: number;
    correctionTargetZ?: number;
    correctionDuration?: number;
    correctionElapsed?: number;
    // Attack prediction
    isWindingUp?: boolean;
    windupStartTime?: number;
    predictedTargetId?: string;
    // Stale detection
    lastUpdateTime: number;
    isStale: boolean;
}

const INTERPOLATION_BUFFER_SIZE = 5;
const RENDER_DELAY_MS = 100; // 100ms render delay for smooth interpolation
const STALE_THRESHOLD_MS = 500; // Entity considered stale after 500ms without updates
const MAX_EXTRAPOLATION_MS = 150; // Don't extrapolate more than 150ms into future

// Dead reckoning correction thresholds
const CORRECTION_INSTANT_THRESHOLD = 0.5; // < 0.5 units: instant correction
const CORRECTION_FAST_THRESHOLD = 2.0; // 0.5-2 units: 150ms blend
const CORRECTION_SLOW_THRESHOLD = 5.0; // 2-5 units: 300ms blend
// > 5 units: teleport with fade effect

// Mobile detection utility for performance optimizations
function isMobile(): boolean {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
           ('ontouchstart' in window) ||
           (navigator.maxTouchPoints > 0);
}

class InterpolationBuffer {
    private states: Map<string, EntityInterpolationState> = new Map();
    
    push(entityId: string, snapshot: PositionSnapshot) {
        let state = this.states.get(entityId);
        
        if (!state) {
            // First time seeing this entity - snap to position immediately
            state = {
                buffer: [],
                renderX: snapshot.x,
                renderZ: snapshot.z,
                lastUpdateTime: snapshot.timestamp,
                isStale: false
            };
            this.states.set(entityId, state);
        }
        
        // Guard against time going backwards (clock sync issues)
        if (state.buffer.length > 0) {
            const lastSnapshot = state.buffer[state.buffer.length - 1];
            if (snapshot.timestamp < lastSnapshot.timestamp) {
                return; // Ignore out-of-order packet
            }
        }
        
        // Add to buffer
        state.buffer.push(snapshot);
        state.lastUpdateTime = snapshot.timestamp;
        state.isStale = false;
        
        // Keep buffer size limited
        while (state.buffer.length > INTERPOLATION_BUFFER_SIZE) {
            state.buffer.shift();
        }
        
        // Calculate dead reckoning correction if needed
        this.calculateCorrection(entityId, snapshot);
    }
    
    private calculateCorrection(entityId: string, newSnapshot: PositionSnapshot) {
        const state = this.states.get(entityId);
        if (!state) return;
        
        // Calculate distance between predicted position and server position
        const dx = newSnapshot.x - state.renderX;
        const dz = newSnapshot.z - state.renderZ;
        const distance = Math.sqrt(dx * dx + dz * dz);
        
        // Check for entity respawn (same ID but huge position change)
        if (distance > 50) {
            // Treat as respawn - snap immediately
            state.renderX = newSnapshot.x;
            state.renderZ = newSnapshot.z;
            state.correctionDuration = undefined;
            return;
        }
        
        if (distance < CORRECTION_INSTANT_THRESHOLD) {
            // Micro-correction: apply instantly
            state.renderX = newSnapshot.x;
            state.renderZ = newSnapshot.z;
            state.correctionDuration = undefined;
        } else if (distance < CORRECTION_FAST_THRESHOLD) {
            // Small correction: blend over 150ms
            this.startCorrection(state, newSnapshot, 150);
        } else if (distance < CORRECTION_SLOW_THRESHOLD) {
            // Medium correction: blend over 300ms with ease-out
            this.startCorrection(state, newSnapshot, 300);
        } else {
            // Large correction: will be handled as teleport in getPosition
            this.startCorrection(state, newSnapshot, 400);
            state.isStale = true; // Mark as potentially desync'd
        }
    }
    
    private startCorrection(state: EntityInterpolationState, target: PositionSnapshot, durationMs: number) {
        state.correctionStartX = state.renderX;
        state.correctionStartZ = state.renderZ;
        state.correctionTargetX = target.x;
        state.correctionTargetZ = target.z;
        state.correctionDuration = durationMs;
        state.correctionElapsed = 0;
    }
    
    getInterpolatedPosition(entityId: string, currentTime: number, deltaTime: number): { x: number, z: number, isStale: boolean, velocityX: number, velocityZ: number } | null {
        const state = this.states.get(entityId);
        if (!state || state.buffer.length === 0) return null;
        
        // Check for stale data
        const timeSinceUpdate = currentTime - state.lastUpdateTime;
        if (timeSinceUpdate > STALE_THRESHOLD_MS) {
            state.isStale = true;
        }
        
        // Get latest snapshot for position and velocity
        const latestSnapshot = state.buffer[state.buffer.length - 1];
        
        // SNAPPY: Always return the latest server position directly
        // No blending/correction - snap to server position like local chars
        state.renderX = latestSnapshot.x;
        state.renderZ = latestSnapshot.z;
        
        // Clear any pending corrections since we're snapping
        state.correctionDuration = undefined;
        
        return {
            x: state.renderX,
            z: state.renderZ,
            isStale: state.isStale,
            velocityX: latestSnapshot.velocityX,
            velocityZ: latestSnapshot.velocityZ
        };
    }
    
    getState(entityId: string): EntityInterpolationState | undefined {
        return this.states.get(entityId);
    }
    
    remove(entityId: string) {
        this.states.delete(entityId);
    }
    
    // Called when entity dies during correction blend
    cancelCorrection(entityId: string) {
        const state = this.states.get(entityId);
        if (state) {
            state.correctionDuration = undefined;
        }
    }
    
    setAttackPrediction(entityId: string, targetId: string, isWindingUp: boolean) {
        const state = this.states.get(entityId);
        if (state) {
            state.isWindingUp = isWindingUp;
            state.windupStartTime = isWindingUp ? Date.now() : undefined;
            state.predictedTargetId = targetId;
        }
    }
    
    clear() {
        this.states.clear();
    }
}

// Zone Definitions
interface ZoneConfig {
    tier: MonsterTier;
    centerX: number;
    centerZ: number;
    radius: number;
    count: number;
    spawnInterval: number;
    lastSpawn: number;
    packSize: number;
}

interface MonsterDefinition {
    meshFactory: () => THREE.Group;
    hp: number;
    damage: number;
    speed: number;
    range: number;
    xp: number;
    element: ElementalType;
    level: number;
    name: string;
    hitSound: Target['hitSound'];
    hitboxRadius: number;
    hitboxHeight: number;
}

export class Game {
    private scene: THREE.Scene;
    private camera: THREE.PerspectiveCamera;
    private renderer: THREE.WebGLRenderer;
    private clock: THREE.Clock;
    private jellies: Jelly[] = [];
    private selectedJellies: Jelly[] = [];
    private targets: Target[] = [];
    public callbacks: UpdateCallbacks;
    public audioManager: AudioManager;

    private animationFrameId: number = 0;
    private nextId = 0;

    private raycaster: THREE.Raycaster;
    private pointer: THREE.Vector2;
    private remoteJellies: Map<string, THREE.Group> = new Map();
    private remotePlayers: Map<string, any> = new Map();
    private localPlayerSlotIndex: number = 0;
    private worldEntityTargets: Map<string, Target> = new Map();
    private jellyNetworkMap: Map<string, Jelly> = new Map();

    // Minimap
    private minimapCanvas: HTMLCanvasElement;
    private minimapCtx: CanvasRenderingContext2D; // Store player profiles to look up teams
    private lastFrameTime = 0;

    private groundPlane: THREE.Plane;
    private hoveredTarget: Target | null = null;
    private selectedTarget: Target | null = null;

    // Optimization: Raycast against hitboxes ONLY, not complex meshes
    private hitboxMeshes: THREE.Object3D[] = [];

    private effects: Effect[] = [];

    private targetIndicator: THREE.Mesh;
    private hoverIndicator: THREE.Mesh;
    private selectionIndicators: THREE.Mesh[] = [];

    // Input Handling State
    private longPressTimer: any = null;
    private touchStartX: number = 0;
    private touchStartY: number = 0;
    private isTouchDragging: boolean = false;
    private isLongPress: boolean = false;

    // Network interpolation buffer for AAA-quality smoothing
    private interpolationBuffer: InterpolationBuffer = new InterpolationBuffer();
    private lastKnownEntityCount: number = 0;
    
    // Attack prediction visuals
    private attackWarningIndicators: Map<string, THREE.Mesh> = new Map();

    // Map Configuration
    private zones: ZoneConfig[] = [];

    // Asset Cache (Memory Optimization)
    private geometryCache: Record<string, THREE.BufferGeometry> = {};
    private materialCache: Record<string, THREE.Material> = {};

    // Render Loop Optimization
    private frameCount = 0;
    private readonly UI_UPDATE_INTERVAL = 4; // Update UI every 4 frames instead of 1

    // Network throttling for smooth but efficient updates
    private networkUpdateAccumulator = 0;
    private readonly NETWORK_UPDATE_RATE = 1 / 20; // 20 Hz (50ms) - good balance of smoothness and bandwidth

    private particleGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);

    // Particle pool for performance optimization (reduces GC and draw call overhead)
    private particlePool: THREE.Mesh[] = [];
    private particlePoolSize = isMobile() ? 50 : 100; // Smaller pool on mobile
    private activeParticles: Set<THREE.Mesh> = new Set();

    // LOD (Level of Detail) and Distance Culling configuration
    // These are the key rendering optimizations for mobile performance
    // More aggressive distances on mobile for better FPS
    private readonly LOD_DISTANCE_HIGH = isMobile() ? 20 : 30;    // Full detail close range
    private readonly LOD_DISTANCE_MED = isMobile() ? 40 : 60;     // Medium detail
    private readonly LOD_DISTANCE_LOW = isMobile() ? 60 : 100;    // Low detail
    private readonly CULLING_DISTANCE = isMobile() ? 80 : 120;    // Hide completely beyond
    private lodUpdateCounter = 0;
    private readonly LOD_UPDATE_INTERVAL = isMobile() ? 5 : 10;   // More frequent LOD updates on mobile for better culling

    // Dynamic Quality Scaling - reduces visual effects when FPS is low
    private lowFpsMode = false;
    private fpsCheckInterval = 30; // Check FPS every 30 frames
    private readonly LOW_FPS_THRESHOLD = 25; // Enable low FPS mode below this
    private readonly HIGH_FPS_THRESHOLD = 40; // Disable low FPS mode above this

    // Performance debugging
    private perfDebugEnabled = true;
    private perfStats = {
        fps: 0,
        frameTime: 0,
        renderTime: 0,
        updateTime: 0,
        networkTime: 0,
        effectsTime: 0,
        interpolationTime: 0,
        jellyUpdateTime: 0,
        entityCount: 0,
        effectCount: 0,
        remoteJellyCount: 0
    };
    private perfFrameTimes: number[] = [];
    private perfLastLogTime = 0;
    private perfOverlay: HTMLDivElement | null = null;

    constructor(private canvas: HTMLCanvasElement, callbacks: UpdateCallbacks, private selectedCharacters: CharacterConfig[], private isMultiplayer: boolean = false) {
        this.callbacks = callbacks;
        this.scene = new THREE.Scene();

        this.camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 1000);

        // Disable antialias on mobile for significant FPS improvement
        const mobile = isMobile();
        this.renderer = new THREE.WebGLRenderer({ 
            canvas: this.canvas, 
            antialias: !mobile, // Disable on mobile
            alpha: true,
            powerPreference: mobile ? 'low-power' : 'high-performance'
        });
        this.renderer.shadowMap.enabled = !mobile; // Will be overridden in init() but set here too
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.clock = new THREE.Clock();
        this.audioManager = new AudioManager();

        this.raycaster = new THREE.Raycaster();
        this.pointer = new THREE.Vector2();
        this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

        this.initAssets();
        this.initZones(); // Initialize zones for both SP and MP (host will use them)
    }

    private initAssets() {
        // Initialize shared materials and geometries once
        // On mobile, use MeshBasicMaterial (no lighting calculations) for better performance
        // On desktop, use MeshStandardMaterial for better visuals
        const mobile = isMobile();
        
        if (mobile) {
            // MeshBasicMaterial - no lighting, much faster on mobile GPUs
            this.materialCache['wood'] = new THREE.MeshBasicMaterial({ color: 0x5D4037 });
            this.materialCache['leaves'] = new THREE.MeshBasicMaterial({ color: 0x2E7D32 });
            this.materialCache['stone'] = new THREE.MeshBasicMaterial({ color: 0x757575 });
            this.materialCache['gold'] = new THREE.MeshBasicMaterial({ color: 0xFFD700 });
            this.materialCache['crystal'] = new THREE.MeshBasicMaterial({ color: 0xB388FF, transparent: true, opacity: 0.9 });
            this.materialCache['spider'] = new THREE.MeshBasicMaterial({ color: 0x212121 });
            this.materialCache['wolf'] = new THREE.MeshBasicMaterial({ color: 0x8D6E63 });
            this.materialCache['bear'] = new THREE.MeshBasicMaterial({ color: 0x3E2723 });
            this.materialCache['archer'] = new THREE.MeshBasicMaterial({ color: 0x37474F });
            this.materialCache['golem'] = new THREE.MeshBasicMaterial({ color: 0x546E7A });
            this.materialCache['goblin'] = new THREE.MeshBasicMaterial({ color: 0x558B2F });
            this.materialCache['skeleton'] = new THREE.MeshBasicMaterial({ color: 0xE0E0E0 });
            this.materialCache['orc'] = new THREE.MeshBasicMaterial({ color: 0x2E7D32 });
            this.materialCache['mage'] = new THREE.MeshBasicMaterial({ color: 0x4A148C });
            this.materialCache['dragon'] = new THREE.MeshBasicMaterial({ color: 0xB71C1C });
        } else {
            // MeshStandardMaterial - full PBR lighting for desktop
            this.materialCache['wood'] = new THREE.MeshStandardMaterial({ color: 0x5D4037, flatShading: true });
            this.materialCache['leaves'] = new THREE.MeshStandardMaterial({ color: 0x2E7D32, flatShading: true });
            this.materialCache['stone'] = new THREE.MeshStandardMaterial({ color: 0x757575, flatShading: true });
            this.materialCache['gold'] = new THREE.MeshStandardMaterial({ color: 0xFFD700, flatShading: true, metalness: 0.5, roughness: 0.2 });
            this.materialCache['crystal'] = new THREE.MeshStandardMaterial({ color: 0xB388FF, flatShading: true, transparent: true, opacity: 0.9, emissive: 0x4a148c, emissiveIntensity: 0.2 });
            this.materialCache['spider'] = new THREE.MeshStandardMaterial({ color: 0x212121, flatShading: true });
            this.materialCache['wolf'] = new THREE.MeshStandardMaterial({ color: 0x8D6E63, flatShading: true });
            this.materialCache['bear'] = new THREE.MeshStandardMaterial({ color: 0x3E2723, flatShading: true });
            this.materialCache['archer'] = new THREE.MeshStandardMaterial({ color: 0x37474F, flatShading: true });
            this.materialCache['golem'] = new THREE.MeshStandardMaterial({ color: 0x546E7A, flatShading: true, roughness: 0.9 });
            this.materialCache['goblin'] = new THREE.MeshStandardMaterial({ color: 0x558B2F, flatShading: true });
            this.materialCache['skeleton'] = new THREE.MeshStandardMaterial({ color: 0xE0E0E0, flatShading: true });
            this.materialCache['orc'] = new THREE.MeshStandardMaterial({ color: 0x2E7D32, flatShading: true });
            this.materialCache['mage'] = new THREE.MeshStandardMaterial({ color: 0x4A148C, flatShading: true });
            this.materialCache['dragon'] = new THREE.MeshStandardMaterial({ color: 0xB71C1C, flatShading: true });
        }
        
        // These are always basic materials (no lighting needed)
        this.materialCache['eyes_red'] = new THREE.MeshBasicMaterial({ color: 0xD50000 });
        this.materialCache['eyes_boss'] = new THREE.MeshBasicMaterial({ color: 0xFFD700 });
        this.materialCache['hitbox'] = new THREE.MeshBasicMaterial({ visible: false });

        // Common Geometries
        this.geometryCache['box_1'] = new THREE.BoxGeometry(1, 1, 1);
    }

    private getMaterial(key: string): THREE.Material {
        return this.materialCache[key] || this.materialCache['stone'];
    }

    private initZones() {
        const sectors = 5;
        // Same monster counts on mobile and desktop for fair multiplayer
        // Performance is handled via rendering optimizations (LOD, culling), not entity reduction
        
        this.zones.push({ tier: MonsterTier.Tier1_Spider, centerX: 0, centerZ: 0, radius: 25, count: 8, spawnInterval: 5, lastSpawn: 0, packSize: 2 });
        this.zones.push({ tier: MonsterTier.Tier1_Goblin, centerX: 0, centerZ: 0, radius: 30, count: 8, spawnInterval: 6, lastSpawn: 0, packSize: 3 });

        for (let i = 0; i < sectors; i++) {
            const angle = (i / sectors) * Math.PI * 2;
            const distMid = 60;
            const distFar = 110;
            const midX = Math.cos(angle) * distMid;
            const midZ = Math.sin(angle) * distMid;
            const farX = Math.cos(angle) * distFar;
            const farZ = Math.sin(angle) * distFar;

            this.zones.push({ tier: MonsterTier.Tier2_Wolf, centerX: midX, centerZ: midZ, radius: 20, count: 4, spawnInterval: 10, lastSpawn: 0, packSize: 3 });
            this.zones.push({ tier: MonsterTier.Tier2_Skeleton, centerX: midX + 10, centerZ: midZ + 10, radius: 20, count: 4, spawnInterval: 10, lastSpawn: 0, packSize: 4 });
            this.zones.push({ tier: MonsterTier.Tier3_Bear, centerX: farX, centerZ: farZ, radius: 25, count: 2, spawnInterval: 15, lastSpawn: 0, packSize: 2 });
            this.zones.push({ tier: MonsterTier.Tier3_Orc, centerX: farX - 10, centerZ: farZ + 10, radius: 25, count: 3, spawnInterval: 15, lastSpawn: 0, packSize: 2 });
            this.zones.push({ tier: MonsterTier.Tier4_Mage, centerX: farX + 10, centerZ: farZ - 10, radius: 25, count: 2, spawnInterval: 18, lastSpawn: 0, packSize: 1 });
        }

        this.zones.push({ tier: MonsterTier.Boss_Golem, centerX: 80, centerZ: 80, radius: 10, count: 1, spawnInterval: 60, lastSpawn: 0, packSize: 1 });
        this.zones.push({ tier: MonsterTier.Boss_Dragon, centerX: -80, centerZ: -80, radius: 10, count: 1, spawnInterval: 120, lastSpawn: 0, packSize: 1 });
    }

    public init() {
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        
        // Mobile optimizations: reduce pixel ratio and disable expensive features
        const mobile = isMobile();
        // On mobile, cap pixel ratio at 1 for major FPS improvement (huge impact on fill rate)
        // On desktop without GPU, this still helps
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1 : 2));

        this.scene.background = new THREE.Color(0x121212);
        this.scene.fog = new THREE.Fog(0x121212, 60, 160);

        this.camera.position.set(-35, 45, 35);
        this.camera.lookAt(0, 0, 0);

        const ambientLight = new THREE.AmbientLight(0xffffff, mobile ? 0.8 : 0.6); // Brighter ambient on mobile to compensate for no shadows
        this.scene.add(ambientLight);

        const directionalLight = new THREE.DirectionalLight(0xffffff, mobile ? 1.5 : 2.0);
        directionalLight.position.set(10, 30, 10);
        
        // Disable shadows entirely on mobile for major FPS improvement
        if (mobile) {
            this.renderer.shadowMap.enabled = false;
            directionalLight.castShadow = false;
        } else {
            this.renderer.shadowMap.enabled = true;
            this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
            directionalLight.castShadow = true;
            directionalLight.shadow.mapSize.width = 1024; // Reduced from 2048
            directionalLight.shadow.mapSize.height = 1024;
        }
        this.scene.add(directionalLight);

        const groundGeometry = new THREE.PlaneGeometry(400, 400);
        const groundMaterial = new THREE.MeshStandardMaterial({ color: 0x2d3a28, roughness: 0.8 });
        const ground = new THREE.Mesh(groundGeometry, groundMaterial);
        ground.rotation.x = -Math.PI / 2;
        ground.receiveShadow = true;
        ground.name = 'ground';
        this.scene.add(ground);

        const gridHelper = new THREE.GridHelper(400, 200, 0x111111, 0x1a2d1a);
        gridHelper.material.opacity = 0.2;
        gridHelper.material.transparent = true;
        gridHelper.position.y = 0.02;
        this.scene.add(gridHelper);

        this.targetIndicator = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.8, 32), new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, side: THREE.DoubleSide }));
        this.targetIndicator.rotation.x = Math.PI / 2;
        this.targetIndicator.visible = false;
        this.targetIndicator.userData.keepGeometry = true;
        this.scene.add(this.targetIndicator);

        this.hoverIndicator = new THREE.Mesh(new THREE.RingGeometry(0.8, 0.9, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
        this.hoverIndicator.rotation.x = Math.PI / 2;
        this.hoverIndicator.visible = false;
        this.hoverIndicator.userData.keepGeometry = true;
        this.scene.add(this.hoverIndicator);

        // Only create jellies immediately for single-player
        // For multiplayer, we create them after receiving game_start with slot index
        if (!this.isMultiplayer) {
            this.createJellies();
        }

        for (let i = 0; i < 3; i++) {
            const indicator = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.6, 32), new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
            indicator.rotation.x = Math.PI / 2;
            indicator.visible = false;
            indicator.userData.keepGeometry = true;
            this.scene.add(indicator);
            this.selectionIndicators.push(indicator);
        }

        // For single-player, spawn immediately
        // For multiplayer, wait until we know who the host is (in initMultiplayer callback)
        if (!this.isMultiplayer) {
            this.spawnInitialResources();
            this.updateZoneSpawns(9999);
        } else {
            this.initMultiplayer();
        }

        this.canvas.addEventListener('pointerdown', this.onPointerDown);
        this.canvas.addEventListener('pointermove', this.onPointerMove);
        this.canvas.addEventListener('pointerup', this.onPointerUp);
        this.canvas.addEventListener('pointercancel', this.onPointerUp);
        this.canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); return false; });
        
        // Prevent browser gestures (scroll, zoom, etc.) from interfering with touch input
        this.canvas.style.touchAction = 'none';

        window.addEventListener('resize', this.onWindowResize);
        window.addEventListener('keydown', this.onKeyDown);

        this.initParticlePool();
        this.initMinimap();
        this.initPerfOverlay();
        this.animate();
    }

    private initParticlePool() {
        // Pre-allocate particle meshes for object pooling (reduces GC pressure)
        const poolMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
        for (let i = 0; i < this.particlePoolSize; i++) {
            const mesh = new THREE.Mesh(this.particleGeo, poolMaterial.clone());
            mesh.userData.keepGeometry = true;
            mesh.visible = false;
            this.scene.add(mesh);
            this.particlePool.push(mesh);
        }
    }

    private getPooledParticle(): THREE.Mesh | null {
        // Find an inactive particle from the pool
        for (const particle of this.particlePool) {
            if (!this.activeParticles.has(particle)) {
                this.activeParticles.add(particle);
                particle.visible = true;
                return particle;
            }
        }
        return null; // Pool exhausted
    }

    private releasePooledParticle(particle: THREE.Mesh) {
        particle.visible = false;
        particle.scale.setScalar(1);
        this.activeParticles.delete(particle);
    }

    private startGame() {
        console.log("Game Started");
    }

    private initPerfOverlay() {
        if (!this.perfDebugEnabled) return;
        
        this.perfOverlay = document.createElement('div');
        this.perfOverlay.style.cssText = `
            position: fixed;
            top: 10px;
            left: 10px;
            background: rgba(0, 0, 0, 0.8);
            color: #0f0;
            font-family: monospace;
            font-size: 11px;
            padding: 8px;
            border-radius: 4px;
            z-index: 10000;
            pointer-events: none;
            min-width: 180px;
        `;
        document.body.appendChild(this.perfOverlay);
    }
    
    private updatePerfOverlay() {
        if (!this.perfOverlay || !this.perfDebugEnabled) return;
        
        const fps = this.perfStats.fps.toFixed(0);
        const fpsColor = this.perfStats.fps >= 55 ? '#0f0' : this.perfStats.fps >= 30 ? '#ff0' : '#f00';
        
        // Get network latency
        const latency = this.isMultiplayer ? Network.getInstance().getLatency() : 0;
        const latencyColor = latency < 50 ? '#0f0' : latency < 100 ? '#ff0' : '#f00';
        
        // Count visible vs culled entities
        const visibleCount = this.targets.filter(t => t.mesh?.visible).length;
        const culledCount = this.targets.length - visibleCount;
        
        this.perfOverlay.innerHTML = `
            <div style="color: ${fpsColor}; font-size: 14px; font-weight: bold;">FPS: ${fps}</div>
            <div>Frame: ${this.perfStats.frameTime.toFixed(1)}ms</div>
            ${this.isMultiplayer ? `<div style="color: ${latencyColor}">Ping: ${latency}ms</div>` : ''}
            <hr style="border-color: #333; margin: 4px 0;">
            <div>Render: ${this.perfStats.renderTime.toFixed(1)}ms</div>
            <div>Jellies: ${this.perfStats.jellyUpdateTime.toFixed(1)}ms</div>
            <div>Effects: ${this.perfStats.effectsTime.toFixed(1)}ms</div>
            <div>Interp: ${this.perfStats.interpolationTime.toFixed(1)}ms</div>
            <div>Network: ${this.perfStats.networkTime.toFixed(1)}ms</div>
            <hr style="border-color: #333; margin: 4px 0;">
            <div>Visible: ${visibleCount} | Culled: ${culledCount}</div>
            <div>Effects: ${this.perfStats.effectCount}</div>
            <div>Particles: ${this.activeParticles.size}/${this.particlePoolSize}</div>
            <div style="color: #0ff; font-size: 9px;">Mobile: ${isMobile() ? 'YES' : 'NO'}</div>
            <hr style="border-color: #333; margin: 4px 0;">
            <div style="font-size: 9px; color: #888;">Press P to toggle</div>
        `;
    }
    
    private togglePerfOverlay() {
        this.perfDebugEnabled = !this.perfDebugEnabled;
        
        if (this.perfDebugEnabled && !this.perfOverlay) {
            this.initPerfOverlay();
        }
        
        if (this.perfOverlay) {
            this.perfOverlay.style.display = this.perfDebugEnabled ? 'block' : 'none';
        }
    }

    private initMinimap() {
        // Create minimap canvas overlay
        this.minimapCanvas = document.createElement('canvas');
        this.minimapCanvas.width = 200;
        this.minimapCanvas.height = 200;
        this.minimapCanvas.style.position = 'fixed';
        this.minimapCanvas.style.bottom = '10px';  // Changed from top to bottom
        this.minimapCanvas.style.right = '10px';
        this.minimapCanvas.style.border = '2px solid #fff';
        this.minimapCanvas.style.backgroundColor = 'rgba(0, 0, 0, 0.7)';
        this.minimapCanvas.style.zIndex = '1000';
        this.minimapCanvas.style.borderRadius = '8px';
        document.body.appendChild(this.minimapCanvas);

        this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    }

    private updateMinimap() {
        if (!this.minimapCtx) return;

        const ctx = this.minimapCtx;
        const width = this.minimapCanvas.width;
        const height = this.minimapCanvas.height;

        // Clear
        ctx.clearRect(0, 0, width, height);

        // World bounds (adjust based on your actual world size)
        const worldSize = 200; // Your world goes from -100 to 100 roughly
        const scale = width / worldSize;
        const centerX = width / 2;
        const centerY = height / 2;

        // Helper to convert world coords to minimap coords
        const toMinimapX = (x: number) => centerX + x * scale;
        const toMinimapY = (z: number) => centerY + z * scale;

        // Draw zone boundaries (faint grid)
        ctx.strokeStyle = 'rgba(100, 100, 100, 0.3)';
        ctx.lineWidth = 1;
        for (let i = -100; i <= 100; i += 20) {
            ctx.beginPath();
            ctx.moveTo(toMinimapX(i), toMinimapY(-100));
            ctx.lineTo(toMinimapX(i), toMinimapY(100));
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(toMinimapX(-100), toMinimapY(i));
            ctx.lineTo(toMinimapX(100), toMinimapY(i));
            ctx.stroke();
        }

        // Draw monsters (red dots)
        ctx.fillStyle = '#ff4444';
        this.targets.filter(t => t.type === TargetType.Monster && t.hp > 0).forEach(monster => {
            ctx.beginPath();
            ctx.arc(toMinimapX(monster.mesh.position.x), toMinimapY(monster.mesh.position.z), 2, 0, Math.PI * 2);
            ctx.fill();
        });

        // Draw resources (green dots)
        ctx.fillStyle = '#44ff44';
        this.targets.filter(t => t.type === TargetType.Resource).forEach(resource => {
            ctx.beginPath();
            ctx.arc(toMinimapX(resource.mesh.position.x), toMinimapY(resource.mesh.position.z), 2, 0, Math.PI * 2);
            ctx.fill();
        });

        // Draw local jellies (blue dots with outline)
        ctx.fillStyle = '#4444ff';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1;
        this.jellies.forEach(jelly => {
            ctx.beginPath();
            ctx.arc(toMinimapX(jelly.mesh.position.x), toMinimapY(jelly.mesh.position.z), 3, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        });

        // Draw remote jellies (cyan dots)
        ctx.fillStyle = '#00ffff';
        this.remoteJellies.forEach(mesh => {
            ctx.beginPath();
            ctx.arc(toMinimapX(mesh.position.x), toMinimapY(mesh.position.z), 3, 0, Math.PI * 2);
            ctx.fill();
        });

        // Draw legend
        ctx.font = '10px monospace';
        ctx.fillStyle = '#fff';
        ctx.fillText('You', 10, height - 40);
        ctx.fillStyle = '#4444ff';
        ctx.fillRect(45, height - 48, 8, 8);

        ctx.fillStyle = '#fff';
        ctx.fillText('Others', 10, height - 25);
        ctx.fillStyle = '#00ffff';
        ctx.fillRect(45, height - 33, 8, 8);

        ctx.fillStyle = '#fff';
        ctx.fillText('Monsters', 10, height - 10);
        ctx.fillStyle = '#ff4444';
        ctx.fillRect(60, height - 18, 8, 8);
    }



    private initMultiplayer() {
        const net = Network.getInstance();
        net.setCallbacks({
            onGameStart: (data: any) => {
                console.log("Game Started! Players:", data.players);
                console.log("Host ID from server:", data.hostId);
                console.log("My socket ID:", net.socket.id);

                if (data.players) {
                    data.players.forEach((p: any) => {
                        this.remotePlayers.set(p.id, p);
                        // Capture local player's slot index for spawn positioning
                        if (p.id === net.socket.id) {
                            this.localPlayerSlotIndex = p.slotIndex || 0;
                            console.log("Local player slot index:", this.localPlayerSlotIndex);
                        }
                    });
                }

                // Now create jellies with correct spawn position based on slot index
                this.createJellies();
                this.startGame();
            },
            onPlayerUpdate: (data: any) => {
                this.handleRemotePlayerUpdate(data);
            },
            onPvPDamage: (data: any) => {
                this.handlePvPDamage(data);
            },
            onWorldSnapshot: (data: any) => this.handleWorldSnapshot(data),
            onEntityUpdate: (data: any) => this.handleEntityUpdate(data),
            onEntityRemoved: (data: any) => this.handleEntityRemoved(data),
            onMonsterAttack: (data: any) => this.handleMonsterAttack(data),
            onMonsterTargeting: (data: any) => this.handleMonsterTargeting(data),
            onCombatAnimation: (data: any) => {
                this.handleCombatEvent(data);
            },
            onGameOver: (data: any) => {
                alert(`Game Over! Winner: ${data.winner}`);
                this.isMultiplayer = false;
                window.location.reload();
            }
        });
    }

    private handleMonsterTargeting(data: any) {
        // data: { monsterId, targetId, targetOwnerId, monsterX, monsterZ, targetX, targetZ }
        if (!data?.monsterId || !data?.targetId) return;
        
        const myId = Network.getInstance().socket.id;
        
        // Update interpolation buffer with targeting info
        this.interpolationBuffer.setAttackPrediction(data.monsterId, data.targetId, true);
        
        // If targeting one of our jellies, show visual warning
        if (data.targetOwnerId === myId) {
            this.showAttackWarning(data.monsterId, data.targetId);
        }
    }

    private showAttackWarning(monsterId: string, targetJellyId: string) {
        // Find the monster mesh
        const target = this.worldEntityTargets.get(monsterId);
        if (!target) return;
        
        // Create or update warning indicator
        let indicator = this.attackWarningIndicators.get(monsterId);
        if (!indicator) {
            const geo = new THREE.RingGeometry(0.8, 1.0, 16);
            const mat = new THREE.MeshBasicMaterial({ 
                color: 0xff0000, 
                transparent: true, 
                opacity: 0.6,
                side: THREE.DoubleSide 
            });
            indicator = new THREE.Mesh(geo, mat);
            indicator.rotation.x = -Math.PI / 2;
            this.scene.add(indicator);
            this.attackWarningIndicators.set(monsterId, indicator);
        }
        
        indicator.visible = true;
        indicator.position.copy(target.mesh.position);
        indicator.position.y = 0.15;
        
        // Pulse animation effect
        const startTime = this.clock.getElapsedTime();
        this.effects.push({
            mesh: indicator,
            startTime,
            duration: 1.5,
            removeOnComplete: false,
            update: (dt, elapsed) => {
                const pulse = 1 + Math.sin(elapsed * 10) * 0.2;
                indicator!.scale.setScalar(pulse);
                (indicator!.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - elapsed / 1.5);
            }
        });
        
        // Auto-hide after duration
        setTimeout(() => {
            if (indicator) indicator.visible = false;
        }, 1500);
    }

    private handleRemotePlayerUpdate(data: any) {
        if (data.id === Network.getInstance().socket.id) return; // Ignore self

        let remoteJelly = this.remoteJellies.get(data.id);
        let target: Target | undefined;

        if (!remoteJelly) {
            const parts = data.id.split('_jelly_');
            if (parts.length === 2) {
                const ownerId = parts[0];
                const index = parseInt(parts[1]);
                const player = this.remotePlayers.get(ownerId);

                if (player && player.team && player.team[index]) {
                    const config = player.team[index];
                    const mesh = Jelly.createMesh(config);
                    mesh.userData.isRemote = true;
                    mesh.userData.id = data.id;
                    // Store target position for interpolation
                    mesh.userData.targetX = data.x;
                    mesh.userData.targetZ = data.z;
                    mesh.userData.targetRotY = data.rotationY || 0;
                    this.scene.add(mesh);
                    this.remoteJellies.set(data.id, mesh);
                    remoteJelly = mesh;

                    target = {
                        id: data.id,
                        mesh: mesh,
                        type: TargetType.Monster, // Treat as enemy for targeting
                        subType: MonsterTier.Tier1_Goblin,
                        hp: data.maxHp || 100,
                        maxHp: data.maxHp || 100,
                        isDying: false,
                        hitColor: 0xff0000,
                        hitSound: 'flesh_hit',
                        xpValue: 50,
                        debuffs: [],
                        elementalType: config.type // Add elemental type for PvP type effectiveness
                    } as any;

                    mesh.userData.targetRef = target;

                    const hitbox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ visible: false }));
                    hitbox.userData.target = target;
                    mesh.add(hitbox);
                    this.hitboxMeshes.push(hitbox);
                    this.targets.push(target);
                }
            }
        } else {
            target = remoteJelly.userData.targetRef;
        }

        if (remoteJelly) {
            // Track last update time for staleness detection
            remoteJelly.userData.lastUpdateTime = Date.now();
            
            // Store target position for smooth interpolation in animate loop
            remoteJelly.userData.targetX = data.x;
            remoteJelly.userData.targetZ = data.z;
            remoteJelly.userData.targetRotY = data.rotationY || 0;
            
            // Update HP and death state
            if (target) {
                if (data.hp !== undefined) {
                    target.hp = data.hp;
                    target.maxHp = data.maxHp || target.maxHp;
                }
                
                // Handle death state sync
                if (data.isDead && !target.isDying) {
                    target.isDying = true;
                    target.hp = 0;
                    // Visual death effect - flatten and grey out
                    const body = remoteJelly.children[0] as THREE.Mesh;
                    if (body && body.material) {
                        (body.material as THREE.MeshStandardMaterial).color.setHex(0x333333);
                    }
                    body?.scale.set(1, 0.2, 1);
                } else if (!data.isDead && target.isDying) {
                    // Revive
                    target.isDying = false;
                    const body = remoteJelly.children[0] as THREE.Mesh;
                    body?.scale.set(1, 1, 1);
                    // Note: color won't restore without knowing original, but HP sync handles it
                }
            }
        }
    }

    private handleWorldSnapshot(data: any) {
        if (!data?.entities) return;
        
        const timestamp = data.timestamp || Date.now();
        const isFullSnapshot = data.fullSnapshot === true;
        const seenIds = new Set<string>();
        
        // Process received entities
        data.entities.forEach((entity: any) => {
            // Push to interpolation buffer for smooth movement
            if (entity.kind === 'monster') {
                this.interpolationBuffer.push(entity.id, {
                    x: entity.x,
                    z: entity.z,
                    velocityX: entity.velocityX || 0,
                    velocityZ: entity.velocityZ || 0,
                    timestamp: timestamp,
                    state: entity.state,
                    targetId: entity.targetId,
                    targetX: entity.targetX,
                    targetZ: entity.targetZ
                });
            }
            
            this.applyWorldEntity(entity, timestamp);
            if (entity.id) seenIds.add(entity.id);
        });

        // Only hide entities on full snapshots (delta updates don't include all entities)
        if (isFullSnapshot) {
            this.worldEntityTargets.forEach((target, entityId) => {
                if (!seenIds.has(entityId)) {
                    target.mesh.visible = false;
                    // Clean up interpolation buffer for removed entities
                    this.interpolationBuffer.remove(entityId);
                } else {
                    target.mesh.visible = true;
                }
            });
            
            // Track entity count for detecting removals
            if (data.totalEntityCount !== undefined) {
                this.lastKnownEntityCount = data.totalEntityCount;
            }
        }
    }

    private handleEntityUpdate(entity: any) {
        if (!entity) return;
        this.applyWorldEntity(entity);
    }

    private handleEntityRemoved(data: any) {
        if (!data?.id) return;

        const target = this.worldEntityTargets.get(data.id);
        const myId = Network.getInstance().socket.id;
        
        // Cancel any ongoing interpolation/correction for this entity
        this.interpolationBuffer.cancelCorrection(data.id);
        this.interpolationBuffer.remove(data.id);
        
        // Remove attack warning indicator if exists
        const warningIndicator = this.attackWarningIndicators.get(data.id);
        if (warningIndicator) {
            this.scene.remove(warningIndicator);
            warningIndicator.geometry.dispose();
            (warningIndicator.material as THREE.Material).dispose();
            this.attackWarningIndicators.delete(data.id);
        }
        
        if (data.awardedTo === myId) {
            if (data.resourceReward) {
                this.callbacks.onResourceGained(data.resourceReward.type, data.resourceReward.amount);
            }
            if (data.xpReward) {
                this.callbacks.onXPGained(data.xpReward);
            }
            if (target && target.type === TargetType.Monster) {
                this.handleLootDrop(target);
                if (target.subType === MonsterTier.Boss_Golem || target.subType === MonsterTier.Boss_Dragon) {
                    this.handleLootDrop(target);
                    this.handleLootDrop(target);
                }
            }
        }

        if (!target) return;

        this.worldEntityTargets.delete(data.id);
        this.removeTarget(target, { skipRespawn: true });
    }

    private handleMonsterAttack(data: any) {
        if (!data?.jellyId) return;
        const jelly = this.jellyNetworkMap.get(data.jellyId);
        if (!jelly) return;
        
        // Apply damage to our jelly
        jelly.takeDamage(data.damage || 0);
        
        // Play attack animation on the monster that attacked us
        if (data.monsterId) {
            const monster = this.worldEntityTargets.get(data.monsterId);
            if (monster && monster.subType) {
                // Play monster attack effect with target position (our jelly's position)
                this.playMonsterAttackEffect(monster.mesh as THREE.Group, monster.subType as MonsterTier, jelly.mesh.position);
            }
        }
        
        // Show damage number on our jelly
        const screenPos = this.worldToScreen(jelly.mesh.position, 1);
        this.callbacks.onDamageDealt(data.damage || 0, screenPos, 'player', false);
    }

    private handlePvPDamage(data: any) {
        // data: { targetJellyId: string, damage: number, attackerId: string }
        if (!data?.targetJellyId || !data?.damage) return;
        
        // Check if the target is one of our jellies
        const jelly = this.jellyNetworkMap.get(data.targetJellyId);
        if (!jelly) return;
        
        console.log(`PvP Damage received: ${data.damage} to ${data.targetJellyId}`);
        jelly.takeDamage(data.damage);
        
        // Show damage number
        const screenPos = this.worldToScreen(jelly.mesh.position, 1.5);
        this.callbacks.onDamageDealt(data.damage, screenPos, 'player', false);
    }

    private applyWorldEntity(entity: any, timestamp?: number) {
        if (!entity?.id) return;
        const position = new THREE.Vector3(entity.x, 0, entity.z);
        let target = this.worldEntityTargets.get(entity.id);

        if (!target) {
            if (entity.kind === 'resource') {
                target = this.createResourceTargetFromNetwork(entity, position);
            } else if (entity.kind === 'monster') {
                target = this.createMonsterTargetFromNetwork(entity, position);
            }

            if (!target) return;
            target.mesh.userData.entityId = entity.id;
            target.mesh.userData.entityKind = entity.kind;
            this.worldEntityTargets.set(entity.id, target);
        }

        // For monsters, store velocity and target data for client-side prediction
        if (entity.kind === 'monster') {
            target.mesh.userData.velocityX = entity.velocityX || 0;
            target.mesh.userData.velocityZ = entity.velocityZ || 0;
            target.mesh.userData.targetId = entity.targetId;
            target.mesh.userData.targetX = entity.targetX;
            target.mesh.userData.targetZ = entity.targetZ;
            target.mesh.userData.serverState = entity.state;
            
            // Don't directly set position - let interpolation buffer handle it
            // Just store the server position for reference
            target.mesh.userData.serverX = entity.x;
            target.mesh.userData.serverZ = entity.z;
            
            // For first spawn, initialize visual position
            if (!target.mesh.userData.initialized) {
                target.mesh.position.copy(position);
                target.mesh.userData.initialized = true;
            }
        } else {
            // Resources don't need interpolation - just set position
            target.mesh.position.copy(position);
        }

        target.hp = entity.hp;
        target.maxHp = entity.maxHp;
        target.mesh.visible = true;
        target.mesh.userData.lastSeen = timestamp ?? performance.now();
    }

    private createResourceTargetFromNetwork(entity: any, position: THREE.Vector3): Target | null {
        const resourceType = entity.type as ResourceType;
        const container = new THREE.Group();
        container.position.copy(position);

        const resourceMesh = this.createResourceMesh(resourceType);
        container.add(resourceMesh);

        const isTree = resourceType === ResourceType.Wood;
        const hitboxHeight = isTree ? 4 : 2.5;
        const hitbox = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, hitboxHeight, 8), this.getMaterial('hitbox'));
        hitbox.position.y = hitboxHeight / 2;
        container.add(hitbox);

        const elementalType = resourceType === ResourceType.Wood
            ? ElementalType.Grass
            : resourceType === ResourceType.Gold
                ? ElementalType.Rock
                : ElementalType.Psychic;

        const hitColor = resourceType === ResourceType.Wood ? 0x5D4037 : resourceType === ResourceType.Gold ? 0xFFD700 : 0xB388FF;
        const hitSound: Target['hitSound'] = resourceType === ResourceType.Wood ? 'chop' : resourceType === ResourceType.Gold ? 'clink' : 'crystal_hit';
        const name = resourceType === ResourceType.Wood ? 'Ancient Tree' : resourceType === ResourceType.Gold ? 'Gold Vein' : 'Mystic Crystal';

        return this.addTarget({
            type: TargetType.Resource,
            resourceType,
            elementalType,
            mesh: container,
            hp: entity.hp,
            maxHp: entity.maxHp,
            level: 1,
            damage: 0,
            attackRange: 0,
            hitColor,
            hitSound,
            xpValue: 0,
            name
        }, hitbox);
    }

    private createMonsterTargetFromNetwork(entity: any, position: THREE.Vector3): Target | null {
        const tier = entity.type as MonsterTier;
        const definition = this.getMonsterDefinition(tier);
        if (!definition) return null;

        const container = new THREE.Group();
        container.position.copy(position);
        container.add(definition.meshFactory());

        const hitbox = new THREE.Mesh(new THREE.CylinderGeometry(definition.hitboxRadius, definition.hitboxRadius, definition.hitboxHeight, 8), this.getMaterial('hitbox'));
        hitbox.position.y = definition.hitboxHeight / 2;
        container.add(hitbox);

        return this.addTarget({
            type: TargetType.Monster,
            subType: tier,
            mesh: container,
            hp: entity.hp,
            maxHp: entity.maxHp,
            damage: definition.damage,
            attackRange: definition.range,
            level: definition.level,
            elementalType: definition.element,
            hitColor: (tier === MonsterTier.Boss_Golem || tier === MonsterTier.Boss_Dragon) ? 0x90a4ae : 0xff0000,
            hitSound: definition.hitSound,
            xpValue: definition.xp,
            name: definition.name
        }, hitbox);
    }

    private createResourceMesh(type: ResourceType): THREE.Group {
        switch (type) {
            case ResourceType.Gold: return this.createVoxelGold();
            case ResourceType.Wood: return this.createVoxelTree();
            case ResourceType.Crystal: return this.createVoxelCrystal();
            default: return this.createVoxelCrystal();
        }
    }

    private handleCombatEvent(data: any) {
        if (!data) return;
        
        // Ignore events from our own jellies (we already play them locally)
        const myId = Network.getInstance().socket.id;
        if (data.jellyId && data.jellyId.startsWith(myId)) return;
        
        // Find the remote jelly mesh
        const remoteMesh = this.remoteJellies.get(data.jellyId);
        if (!remoteMesh) return;
        
        if (data.type === 'attack') {
            // Play attack animation on remote jelly
            this.playRemoteAttackAnimation(remoteMesh, data);
        } else if (data.type === 'ability') {
            // Play ability visual effect
            this.playRemoteAbilityAnimation(remoteMesh, data);
        }
    }

    /**
     * Shared attack animation helper - plays weapon swing and body lurch animation
     * Used by local jellies, remote jellies, and can be adapted for monsters
     */
    private playAttackAnimationOnMesh(mesh: THREE.Group, targetPosition?: THREE.Vector3, hasWeapon: boolean = true) {
        const body = mesh.children[0] as THREE.Mesh;
        if (!body) return;

        // Face target instantly if provided
        // Eyes are on +Z face, so add PI to atan2 result
        if (targetPosition) {
            const dx = targetPosition.x - mesh.position.x;
            const dz = targetPosition.z - mesh.position.z;
            mesh.rotation.y = Math.atan2(dx, dz) + Math.PI;
        }

        // Find toolPivot and sword if this is a jelly with weapons
        let toolPivot: THREE.Group | null = null;
        let sword: THREE.Group | null = null;
        
        if (hasWeapon) {
            // toolPivot is a Group child of body
            toolPivot = body.children.find(c => c.type === 'Group') as THREE.Group | null;
            if (toolPivot && toolPivot.children.length > 0) {
                sword = toolPivot.children[0] as THREE.Group; // sword is first child
            }
        }

        // Show sword during attack
        if (sword) {
            sword.visible = true;
        }

        const startTime = this.clock.getElapsedTime();
        const duration = 0.4;
        const originalBodyRotY = body.rotation.y;

        this.effects.push({
            mesh: body as THREE.Object3D,
            startTime,
            duration,
            removeOnComplete: false,
            update: (dt, elapsed) => {
                const progress = Math.min(elapsed / duration, 1);
                const swingAngle = Math.sin(progress * Math.PI);

                // Weapon swing animation
                if (toolPivot) {
                    toolPivot.rotation.x = -swingAngle * 2;
                }

                // Body lurch forward
                body.position.z = swingAngle * 0.3;
                body.rotation.y = originalBodyRotY + swingAngle * 0.2;

                // Reset when done
                if (progress >= 1) {
                    if (toolPivot) toolPivot.rotation.x = 0;
                    body.position.z = 0;
                    body.rotation.y = originalBodyRotY;
                    if (sword) sword.visible = false;
                }
            }
        });

        // Play sword swing sound
        this.audioManager.play('sword_swing');
    }

    /**
     * Monster-specific attack effects based on monster tier
     * Each monster type has unique visuals and sounds
     */
    private playMonsterAttackEffect(mesh: THREE.Group, tier: MonsterTier, targetPosition?: THREE.Vector3) {
        const body = mesh.children[0] as THREE.Mesh;
        if (!body) return;

        // Face target instantly
        // Eyes are on +Z face, so add PI to atan2 result
        if (targetPosition) {
            const dx = targetPosition.x - mesh.position.x;
            const dz = targetPosition.z - mesh.position.z;
            mesh.rotation.y = Math.atan2(dx, dz) + Math.PI;
        }

        const startTime = this.clock.getElapsedTime();
        const attackPos = mesh.position.clone().add(new THREE.Vector3(0, 0.5, 0));
        
        // Forward direction for particle spawning
        const forward = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), mesh.rotation.y);
        const hitPos = attackPos.clone().add(forward.multiplyScalar(1.5));

        // Get attack config based on tier
        let duration = 0.4;
        let lungeAmount = 0.3;
        let particleColor = 0xff0000;
        let soundName: 'flesh_hit' | 'sword_swing' | 'clink' | 'wolf_growl' | 'bear_roar' | 'golem_slam' | 'dragon_roar' | 'magic_cast' | 'resource_depleted' = 'flesh_hit';

        switch (tier) {
            case MonsterTier.Tier1_Spider:
                // Quick lunge + green web particles
                duration = 0.3;
                lungeAmount = 0.4;
                particleColor = 0x4caf50; // Green
                soundName = 'flesh_hit';
                break;

            case MonsterTier.Tier1_Goblin:
                // Body lunge + slash particles
                duration = 0.35;
                lungeAmount = 0.35;
                particleColor = 0xff5722; // Orange slash
                soundName = 'sword_swing';
                break;

            case MonsterTier.Tier2_Skeleton:
                // Rattle lunge + bone particles
                duration = 0.4;
                lungeAmount = 0.3;
                particleColor = 0xe0e0e0; // Bone white
                soundName = 'clink';
                break;

            case MonsterTier.Tier2_Wolf:
                // Jaw snap + white bite particles
                duration = 0.25;
                lungeAmount = 0.5;
                particleColor = 0xffffff; // White fangs
                soundName = 'wolf_growl';
                break;

            case MonsterTier.Tier3_Bear:
                // Heavy slam + brown dust
                duration = 0.5;
                lungeAmount = 0.4;
                particleColor = 0x5d4037; // Brown dust
                soundName = 'bear_roar';
                break;

            case MonsterTier.Tier3_Orc:
                // Overhead slam + ground crack
                duration = 0.45;
                lungeAmount = 0.35;
                particleColor = 0x2e7d32; // Green orc
                soundName = 'resource_depleted';
                break;

            case MonsterTier.Tier4_Archer:
                // Bow draw (projectile handles itself)
                duration = 0.3;
                lungeAmount = 0.1;
                particleColor = 0x8d6e63; // Brown bow
                soundName = 'sword_swing';
                break;

            case MonsterTier.Tier4_Mage:
                // Magic windup glow
                duration = 0.4;
                lungeAmount = 0.1;
                particleColor = 0x9c27b0; // Purple magic
                soundName = 'magic_cast';
                break;

            case MonsterTier.Boss_Golem:
                // Ground pound + screen shake + debris
                duration = 0.6;
                lungeAmount = 0.5;
                particleColor = 0x546e7a; // Stone grey
                soundName = 'golem_slam';
                // Extra screen shake
                this.addScreenShake(0.3, 0.15);
                break;

            case MonsterTier.Boss_Dragon:
                // Fire breath particles + roar
                duration = 0.7;
                lungeAmount = 0.6;
                particleColor = 0xff5722; // Fire orange
                soundName = 'dragon_roar';
                // Spawn extra fire particles
                for (let i = 0; i < 5; i++) {
                    setTimeout(() => {
                        const firePos = hitPos.clone().add(new THREE.Vector3(
                            (Math.random() - 0.5) * 2,
                            Math.random() * 1.5,
                            (Math.random() - 0.5) * 2
                        ));
                        this.spawnHitParticles(firePos, 0xff4500);
                    }, i * 50);
                }
                break;

            default:
                // Generic attack
                soundName = 'flesh_hit';
        }

        // Play sound
        this.audioManager.play(soundName);

        // Body lunge animation
        const originalZ = body.position.z;
        this.effects.push({
            mesh: body as THREE.Object3D,
            startTime,
            duration,
            removeOnComplete: false,
            update: (dt, elapsed) => {
                const progress = Math.min(elapsed / duration, 1);
                const lunge = Math.sin(progress * Math.PI) * lungeAmount;
                body.position.z = originalZ + lunge;

                // Reset when done
                if (progress >= 1) {
                    body.position.z = originalZ;
                }
            }
        });

        // Spawn hit particles
        this.spawnHitParticles(hitPos, particleColor);
    }

    /**
     * Helper to add screen shake effect
     */
    private addScreenShake(duration: number, intensity: number) {
        const originalPos = this.scene.position.clone();
        const startTime = this.clock.getElapsedTime();
        
        this.effects.push({
            mesh: new THREE.Object3D(), // Dummy mesh
            startTime,
            duration,
            removeOnComplete: false,
            update: (dt, elapsed) => {
                const progress = elapsed / duration;
                const shake = intensity * (1 - progress);
                this.scene.position.x = originalPos.x + (Math.random() - 0.5) * shake;
                this.scene.position.z = originalPos.z + (Math.random() - 0.5) * shake;
                
                if (progress >= 1) {
                    this.scene.position.copy(originalPos);
                }
            }
        });
    }
    
    private playRemoteAttackAnimation(mesh: THREE.Group, data: any) {
        // Use shared attack animation helper with full weapon swing
        // Calculate target position from attack data for facing direction
        const targetPos = new THREE.Vector3(data.x, 0, data.z);
        const forward = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), data.rotationY || 0);
        targetPos.add(forward.multiplyScalar(2));
        
        // Play full attack animation with sword swing (remote jellies have weapons)
        this.playAttackAnimationOnMesh(mesh, targetPos, true);
        
        // Spawn hit particles at attack location
        const attackPos = new THREE.Vector3(data.x, 0.5, data.z);
        attackPos.add(forward.clone().multiplyScalar(1.5));
        this.spawnHitParticles(attackPos, 0xffaa00);
    }
    
    private playRemoteAbilityAnimation(mesh: THREE.Group, data: any) {
        const position = new THREE.Vector3(data.x, 0, data.z);
        const targetPos = data.targetX !== undefined ? new THREE.Vector3(data.targetX, 0, data.targetZ) : position;
        const level = data.level || 1;
        
        // Play the appropriate ability effect based on type
        switch (data.abilityType) {
            case 'meteor':
                this.castMeteor(targetPos, level);
                break;
            case 'tsunami':
                this.castTsunami(position, level);
                break;
            case 'razorleaf':
                // Create a fake jelly reference for the effect
                this.playRemoteRazorLeaf(mesh, position, level);
                break;
            case 'lightning':
                this.playRemoteLightning(mesh, position, level);
                break;
            case 'earthshatter':
                this.castEarthShatter(position, level);
                break;
            case 'psybeam':
                // Psybeam needs a target - skip for remote for now
                break;
            default:
                // Generic ability effect
                this.spawnHitParticles(position, 0x9c27b0);
                break;
        }
    }
    
    private playRemoteRazorLeaf(mesh: THREE.Group, position: THREE.Vector3, level: number) {
        const duration = 4.0 + level;
        const radius = 3.5 + (level * 0.4);
        
        const container = new THREE.Group();
        this.scene.add(container);
        
        const leafCount = 10 + (level * 5);
        const leaves: THREE.Mesh[] = [];
        
        for (let i = 0; i < leafCount; i++) {
            const scaleMult = 0.5 + (level * 0.2);
            const leaf = new THREE.Mesh(
                new THREE.BoxGeometry(scaleMult, 0.05, 0.2 * scaleMult),
                this.getMaterial('leaves')
            );
            container.add(leaf);
            leaves.push(leaf);
        }
        
        this.effects.push({
            mesh: container,
            startTime: this.clock.getElapsedTime(),
            duration: duration,
            update: (dt, elapsed) => {
                // Follow the remote jelly mesh
                container.position.copy(mesh.position);
                
                leaves.forEach((leaf, i) => {
                    const angle = elapsed * (3 + level) + (i / leaves.length) * Math.PI * 2;
                    const r = radius + Math.sin(elapsed * 5 + i) * 0.5;
                    leaf.position.set(Math.cos(angle) * r, 1 + Math.sin(angle * 2) * 0.5, Math.sin(angle) * r);
                    leaf.rotation.y = angle;
                    leaf.rotation.z += dt * 5;
                });
            },
            removeOnComplete: true
        });
    }
    
    private playRemoteLightning(mesh: THREE.Group, position: THREE.Vector3, level: number) {
        const range = 10 + (level * 2);
        
        // For remote player abilities, we need to find valid targets from THEIR perspective
        // This means: our local jellies (their enemies) OR monsters near them
        const myId = Network.getInstance().socket.id;
        
        // Collect potential targets: local jellies + nearby monsters
        const potentialTargets: { pos: THREE.Vector3, isJelly: boolean }[] = [];
        
        // Add our local jellies as potential targets (they are enemies to the remote player)
        this.jellies.forEach(jelly => {
            if (jelly.hp > 0 && jelly.mesh.position.distanceTo(position) <= range) {
                potentialTargets.push({ pos: jelly.mesh.position.clone(), isJelly: true });
            }
        });
        
        // Also add monsters near the remote player
        this.targets.filter(t => 
            t.hp > 0 && !t.isDying && 
            t.type === TargetType.Monster &&
            t.mesh.position.distanceTo(position) <= range
        ).forEach(monster => {
            potentialTargets.push({ pos: monster.mesh.position.clone(), isJelly: false });
        });
        
        // Strike the closest targets
        potentialTargets
            .sort((a, b) => a.pos.distanceTo(position) - b.pos.distanceTo(position))
            .slice(0, 2 + level)
            .forEach((target, i) => {
                setTimeout(() => {
                    this.createBolt(position, target.pos, level);
                    this.spawnHitParticles(target.pos, 0xffeb3b);
                }, i * 80);
            });
    }

    // Broadcast animation events to other players (for visual sync)
    public broadcastAttackAnimation(jellyId: number) {
        if (!this.isMultiplayer) return;
        const jelly = this.jellies[jellyId];
        if (!jelly) return;
        
        const id = `${Network.getInstance().socket.id}_jelly_${jellyId}`;
        Network.getInstance().sendCombatAnimation({
            type: 'attack',
            jellyId: id,
            x: jelly.mesh.position.x,
            z: jelly.mesh.position.z,
            rotationY: jelly.mesh.rotation.y
        });
    }

    public broadcastAbilityAnimation(jellyId: number, abilityType: string, targetPos?: THREE.Vector3) {
        if (!this.isMultiplayer) return;
        const jelly = this.jellies[jellyId];
        if (!jelly) return;
        
        const id = `${Network.getInstance().socket.id}_jelly_${jellyId}`;
        Network.getInstance().sendCombatAnimation({
            type: 'ability',
            jellyId: id,
            abilityType: abilityType,
            x: jelly.mesh.position.x,
            z: jelly.mesh.position.z,
            targetX: targetPos?.x,
            targetZ: targetPos?.z,
            level: jelly.abilityLevel
        });
    }

    private createMonsterMesh(entity: any): THREE.Group {
        const group = new THREE.Group();

        // Simple distinct visuals based on random ID or type if we had it
        // For now, let's make them Green Cubes with eyes to look like Goblins

        const bodyGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
        const bodyMat = new THREE.MeshStandardMaterial({ color: 0x4caf50 }); // Green
        const body = new THREE.Mesh(bodyGeo, bodyMat);
        body.position.y = 0.3;
        body.castShadow = true;

        // Eyes
        const eyeGeo = new THREE.BoxGeometry(0.1, 0.1, 0.05);
        const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff0000 }); // Red eyes
        const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
        leftEye.position.set(-0.15, 0.4, 0.3);
        const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
        rightEye.position.set(0.15, 0.4, 0.3);

        group.add(body);
        group.add(leftEye);
        group.add(rightEye);

        // Add Nameplate/HealthBar placeholder
        // ...

        return group;
    }

    private disposeObject(obj: THREE.Object3D) {
        if (!obj) return;
        obj.visible = false;
        if (obj.parent) obj.parent.remove(obj);
        else this.scene.remove(obj);
        if (obj.userData) obj.userData = {};

        obj.traverse((child) => {
            if (child instanceof THREE.Mesh) {
                if (child.geometry && child.userData.keepGeometry !== true) {
                    // Only dispose geometry if it's not from our shared cache (simple check for now)
                    // In a robust system, we would track reference counts. 
                    // For this implementation, we mostly rely on reused geometry not being disposed.
                    if (!Object.values(this.geometryCache).includes(child.geometry)) {
                        child.geometry.dispose();
                    }
                }
                // Don't dispose cached materials
            }
        });
    }

    private spawnInitialResources() {
        this.createTargets(ResourceType.Gold, 8, this.createVoxelGold.bind(this), 100, 0xFFD700, 'clink', 'Gold Vein');
        this.createTargets(ResourceType.Wood, 15, this.createVoxelTree.bind(this), 150, 0x5D4037, 'chop', 'Ancient Tree');
        this.createTargets(ResourceType.Crystal, 8, this.createVoxelCrystal.bind(this), 200, 0xB388FF, 'crystal_hit', 'Mystic Crystal');
    }

    // --- Optimized Factories ---
    private createVoxelGold(): THREE.Group {
        const group = new THREE.Group();
        const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.8, 1.2), this.getMaterial('stone'));
        base.position.y = 0.4; base.castShadow = true; base.receiveShadow = true;
        group.add(base);
        const positions = [{ x: 0.4, y: 0.7, z: 0.3 }, { x: -0.4, y: 0.6, z: -0.2 }, { x: 0.2, y: 0.5, z: -0.5 }];
        const nugGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
        positions.forEach(pos => {
            const nugget = new THREE.Mesh(nugGeo, this.getMaterial('gold'));
            nugget.position.set(pos.x, pos.y, pos.z);
            nugget.rotation.set(Math.random(), Math.random(), Math.random());
            group.add(nugget);
        });
        return group;
    }

    private createVoxelTree(): THREE.Group {
        const group = new THREE.Group();
        const trunk = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.5, 0.4), this.getMaterial('wood'));
        trunk.position.y = 0.75; trunk.castShadow = true;
        group.add(trunk);
        const leaves1 = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.0, 1.4), this.getMaterial('leaves'));
        leaves1.position.y = 1.8; leaves1.castShadow = true;
        group.add(leaves1);
        return group;
    }

    private createVoxelCrystal(): THREE.Group {
        const group = new THREE.Group();
        const shards = [{ h: 1.5, x: 0, z: 0 }, { h: 1.0, x: 0.4, z: 0.2 }, { h: 0.8, x: -0.3, z: 0.3 }];
        shards.forEach(s => {
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, s.h, 0.3), this.getMaterial('crystal'));
            mesh.position.set(s.x, s.h / 2, s.z);
            group.add(mesh);
        });
        return group;
    }

    private createVoxelSpider(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.5, 1.0), this.getMaterial('spider'));
        body.position.y = 0.5; body.castShadow = true;
        group.add(body);
        const eyeGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
        const eyeL = new THREE.Mesh(eyeGeo, this.getMaterial('eyes_red')); eyeL.position.set(-0.2, 0.6, 0.5);
        const eyeR = new THREE.Mesh(eyeGeo, this.getMaterial('eyes_red')); eyeR.position.set(0.2, 0.6, 0.5);
        group.add(eyeL, eyeR);
        return group;
    }

    private createVoxelGoblin(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.7, 0.4), this.getMaterial('goblin'));
        body.position.y = 0.7; body.castShadow = true; group.add(body);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), this.getMaterial('goblin'));
        head.position.y = 1.2; group.add(head);
        const earGeo = new THREE.BoxGeometry(0.2, 0.1, 0.1);
        const earL = new THREE.Mesh(earGeo, this.getMaterial('goblin')); earL.position.set(-0.3, 1.2, 0);
        const earR = new THREE.Mesh(earGeo, this.getMaterial('goblin')); earR.position.set(0.3, 1.2, 0);
        group.add(earL, earR);
        return group;
    }

    private createVoxelSkeleton(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.3), this.getMaterial('skeleton'));
        body.position.y = 0.9; body.castShadow = true; group.add(body);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), this.getMaterial('skeleton'));
        head.position.y = 1.5; group.add(head);
        return group;
    }

    private createVoxelWolf(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 1.5), this.getMaterial('wolf'));
        body.position.set(0, 0.8, 0); body.castShadow = true; group.add(body);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.8), this.getMaterial('wolf'));
        head.position.set(0, 1.2, 0.9); group.add(head);
        const legGeo = new THREE.BoxGeometry(0.25, 0.8, 0.25);
        const fl = new THREE.Mesh(legGeo, this.getMaterial('wolf')); fl.position.set(-0.3, 0.4, 0.6);
        const fr = new THREE.Mesh(legGeo, this.getMaterial('wolf')); fr.position.set(0.3, 0.4, 0.6);
        const bl = new THREE.Mesh(legGeo, this.getMaterial('wolf')); bl.position.set(-0.3, 0.4, -0.6);
        const br = new THREE.Mesh(legGeo, this.getMaterial('wolf')); br.position.set(0.3, 0.4, -0.6);
        group.add(fl, fr, bl, br);
        return group;
    }

    private createVoxelBear(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 2.0), this.getMaterial('bear'));
        body.position.set(0, 1.2, 0); body.castShadow = true; group.add(body);
        const head = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.9, 1.0), this.getMaterial('bear'));
        head.position.set(0, 1.8, 1.2); group.add(head);
        const legGeo = new THREE.BoxGeometry(0.4, 0.8, 0.4);
        const fl = new THREE.Mesh(legGeo, this.getMaterial('bear')); fl.position.set(-0.6, 0.4, 0.8);
        const fr = new THREE.Mesh(legGeo, this.getMaterial('bear')); fr.position.set(0.6, 0.4, 0.8);
        const bl = new THREE.Mesh(legGeo, this.getMaterial('bear')); bl.position.set(-0.6, 0.4, -0.8);
        const br = new THREE.Mesh(legGeo, this.getMaterial('bear')); br.position.set(0.6, 0.4, -0.8);
        group.add(fl, fr, bl, br);
        return group;
    }

    private createVoxelOrc(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.2, 0.6), this.getMaterial('orc'));
        body.position.y = 1.1; body.castShadow = true; group.add(body);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), this.getMaterial('orc'));
        head.position.y = 1.9; group.add(head);
        return group;
    }

    private createVoxelArcher(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.9, 0.4), this.getMaterial('archer'));
        body.position.y = 0.9; body.castShadow = true; group.add(body);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0x263238 }));
        head.position.y = 1.5; group.add(head);
        const bow = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.05, 4, 8, Math.PI), new THREE.MeshStandardMaterial({ color: 0x8D6E63 }));
        bow.position.set(0.4, 1.0, 0.4); bow.rotation.y = Math.PI / 2; group.add(bow);
        return group;
    }

    private createVoxelMage(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.5, 8), this.getMaterial('mage'));
        body.position.y = 0.75; body.castShadow = true; group.add(body);
        const hat = new THREE.Mesh(new THREE.ConeGeometry(0.4, 0.8, 8), this.getMaterial('mage'));
        hat.position.y = 1.8; group.add(hat);
        return group;
    }

    private createVoxelGolem(): THREE.Group {
        const group = new THREE.Group();
        const torso = new THREE.Mesh(new THREE.BoxGeometry(2.0, 2.5, 1.5), this.getMaterial('golem'));
        torso.position.y = 2.5; torso.castShadow = true; group.add(torso);
        const head = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.0, 1.2), this.getMaterial('golem'));
        head.position.y = 4.0; group.add(head);
        const eye = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.2, 0.2), this.getMaterial('eyes_boss'));
        eye.position.set(0, 4.0, 0.65); group.add(eye);
        const armGeo = new THREE.BoxGeometry(0.8, 2.5, 0.8);
        const armL = new THREE.Mesh(armGeo, this.getMaterial('golem')); armL.position.set(-1.6, 2.5, 0);
        const armR = new THREE.Mesh(armGeo, this.getMaterial('golem')); armR.position.set(1.6, 2.5, 0);
        group.add(armL, armR);
        const legGeo = new THREE.BoxGeometry(0.9, 1.5, 0.9);
        const legL = new THREE.Mesh(legGeo, this.getMaterial('golem')); legL.position.set(-0.6, 0.75, 0);
        const legR = new THREE.Mesh(legGeo, this.getMaterial('golem')); legR.position.set(0.6, 0.75, 0);
        group.add(legL, legR);
        return group;
    }

    private createVoxelDragon(): THREE.Group {
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 4.0), this.getMaterial('dragon'));
        body.position.set(0, 2.0, 0); body.castShadow = true; group.add(body);
        const neck = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 1.5), this.getMaterial('dragon'));
        neck.position.set(0, 2.5, 2.5); neck.rotation.x = -0.5; group.add(neck);
        const head = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.0, 1.5), this.getMaterial('dragon'));
        head.position.set(0, 3.2, 3.2); group.add(head);
        const wingGeo = new THREE.BoxGeometry(4.0, 0.2, 2.0);
        const wingL = new THREE.Mesh(wingGeo, new THREE.MeshStandardMaterial({ color: 0x8E24AA }));
        wingL.position.set(-2.5, 2.5, 0.5);
        const wingR = new THREE.Mesh(wingGeo, new THREE.MeshStandardMaterial({ color: 0x8E24AA }));
        wingR.position.set(2.5, 2.5, 0.5);
        group.add(wingL, wingR);
        return group;
    }

    private createJellies() {
        // Edge spawn positions - safe zones at map edges, away from all monsters
        // 5 positions evenly distributed around the map edge
        // SPAWN_RADIUS = 95 ensures players are outside the starter zone aggro range
        const SPAWN_RADIUS = 95;
        const edgeSpawnPositions = [
            new THREE.Vector3(0, 0.5, -SPAWN_RADIUS),           // North (slot 0)
            new THREE.Vector3(SPAWN_RADIUS * 0.95, 0.5, -SPAWN_RADIUS * 0.31),  // Northeast (slot 1)
            new THREE.Vector3(SPAWN_RADIUS * 0.59, 0.5, SPAWN_RADIUS * 0.81),   // Southeast (slot 2)
            new THREE.Vector3(-SPAWN_RADIUS * 0.59, 0.5, SPAWN_RADIUS * 0.81),  // Southwest (slot 3)
            new THREE.Vector3(-SPAWN_RADIUS * 0.95, 0.5, -SPAWN_RADIUS * 0.31), // Northwest (slot 4)
        ];

        // Get base spawn position based on player's slot index (for multiplayer) or default center spawn (for single player)
        const baseSpawnPos = this.isMultiplayer 
            ? edgeSpawnPositions[this.localPlayerSlotIndex % edgeSpawnPositions.length]
            : new THREE.Vector3(0, 0.5, -SPAWN_RADIUS); // Single player spawns at north edge

        // Position jellies in a small cluster around the base spawn position
        const startPositions = [
            new THREE.Vector3(baseSpawnPos.x - 3, 0.5, baseSpawnPos.z),
            new THREE.Vector3(baseSpawnPos.x, 0.5, baseSpawnPos.z + 3),
            new THREE.Vector3(baseSpawnPos.x + 3, 0.5, baseSpawnPos.z),
        ];

        const initialStats: JellyInitialStats[] = [];

        for (let i = 0; i < this.selectedCharacters.length; i++) {
            const config = this.selectedCharacters[i];
            const jelly = new Jelly(this, i, config);
            jelly.mesh.position.copy(startPositions[i] || new THREE.Vector3(0, 0, 0));
            this.jellies.push(jelly);
            this.scene.add(jelly.mesh);

            // Add jelly hitbox to interactive list
            if (jelly.mesh.children[0]) {
                // For jelly, we can just push the body mesh since it's simple
                this.hitboxMeshes.push(jelly.mesh.children[0]);
            }

            initialStats.push({
                id: jelly.id,
                hp: jelly.hp,
                maxHp: jelly.maxHp,
                mana: jelly.mana,
                maxMana: jelly.maxMana,
                role: jelly.role,
                configId: config.id,
                type: config.type,
                level: jelly.level,
                abilityLevel: jelly.abilityLevel,
                abilityProgress: jelly.abilityProgress
            });
        }

        this.callbacks.onJelliesInitialized(initialStats);
        if (this.jellies.length > 0) this.selectJellies([0]);
    }

    private addTarget(target: Omit<Target, 'id'>, hitbox: THREE.Object3D): Target {
        const newTarget: Target = {
            ...target,
            id: this.nextId++,
            debuffs: [],
        };

        // We attach userData to the HITBOX specifically for efficient raycasting
        hitbox.userData.target = newTarget;

        this.targets.push(newTarget);
        this.hitboxMeshes.push(hitbox); // Optimized Raycast List
        this.scene.add(newTarget.mesh);
        return newTarget;
    }

    private createTargets(resourceType: ResourceType, count: number, meshFactory: () => THREE.Object3D, hp: number, hitColor: number, hitSound: Target['hitSound'], name: string) {
        const isTree = resourceType === ResourceType.Wood;
        let elementalType = ElementalType.Normal;
        if (resourceType === ResourceType.Wood) elementalType = ElementalType.Grass;
        if (resourceType === ResourceType.Gold) elementalType = ElementalType.Rock;
        if (resourceType === ResourceType.Crystal) elementalType = ElementalType.Psychic;

        for (let i = 0; i < count; i++) {
            const container = new THREE.Group();
            const dist = 30 + Math.random() * 60;
            const angle = Math.random() * Math.PI * 2;
            container.position.set(Math.cos(angle) * dist, 0, Math.sin(angle) * dist);

            const visibleMesh = meshFactory();
            container.add(visibleMesh);

            // Optimization: Hitbox is a simple mesh used for raycasting
            const hitboxGeo = new THREE.CylinderGeometry(isTree ? 1.2 : 1.2, isTree ? 1.2 : 1.2, isTree ? 4 : 2.5, 8);
            const hitbox = new THREE.Mesh(hitboxGeo, this.getMaterial('hitbox'));
            hitbox.position.y = isTree ? 2 : 1.25;
            container.add(hitbox);

            this.addTarget({
                type: TargetType.Resource,
                resourceType,
                elementalType,
                mesh: container,
                hp: hp,
                maxHp: hp,
                level: 1,
                damage: 0,
                attackRange: 0,
                hitColor,
                hitSound,
                xpValue: 0,
                name
            }, hitbox);
        }
    }

    private updateZoneSpawns(dt: number) {
        this.zones.forEach(zone => {
            zone.lastSpawn += dt;

            // Helper to count existing monsters in this zone
            const countExisting = () => this.targets.filter(t =>
                t.type === TargetType.Monster &&
                t.subType === zone.tier &&
                t.hp > 0
            ).length;

            // For initial spawn (dt > 100), spawn all at once
            if (dt > 100) {
                while (countExisting() < zone.count) {
                    this.spawnMonsterPack(zone);
                }
                zone.lastSpawn = 0;
            } else {
                // Normal spawning during gameplay
                if (countExisting() < zone.count && zone.lastSpawn > zone.spawnInterval) {
                    zone.lastSpawn = 0;
                    this.spawnMonsterPack(zone);
                }
            }
        });
    }

    private getMonsterDefinition(tier: MonsterTier | string): MonsterDefinition | null {
        switch (tier) {
            case MonsterTier.Tier1_Spider: return { meshFactory: this.createVoxelSpider.bind(this), hp: 60, damage: 12, speed: 2, range: 2, xp: 20, element: ElementalType.Grass, level: 2, name: "Forest Spider", hitSound: 'flesh_hit', hitboxRadius: 1.2, hitboxHeight: 2.5 };
            case MonsterTier.Tier1_Goblin: return { meshFactory: this.createVoxelGoblin.bind(this), hp: 50, damage: 15, speed: 3.5, range: 2, xp: 25, element: ElementalType.Normal, level: 3, name: "Loot Goblin", hitSound: 'flesh_hit', hitboxRadius: 1.2, hitboxHeight: 2.5 };
            case MonsterTier.Tier2_Wolf: return { meshFactory: this.createVoxelWolf.bind(this), hp: 140, damage: 25, speed: 5, range: 2, xp: 50, element: ElementalType.Normal, level: 6, name: "Wild Wolf", hitSound: 'flesh_hit', hitboxRadius: 1.5, hitboxHeight: 2.5 };
            case MonsterTier.Tier2_Skeleton: return { meshFactory: this.createVoxelSkeleton.bind(this), hp: 100, damage: 35, speed: 3, range: 2, xp: 55, element: ElementalType.Electric, level: 7, name: "Cursed Skeleton", hitSound: 'flesh_hit', hitboxRadius: 1.3, hitboxHeight: 2.5 };
            case MonsterTier.Tier3_Bear: return { meshFactory: this.createVoxelBear.bind(this), hp: 400, damage: 50, speed: 1.5, range: 2.5, xp: 150, element: ElementalType.Rock, level: 10, name: "Grizzly Bear", hitSound: 'flesh_hit', hitboxRadius: 1.8, hitboxHeight: 3.5 };
            case MonsterTier.Tier3_Orc: return { meshFactory: this.createVoxelOrc.bind(this), hp: 350, damage: 60, speed: 2, range: 2.5, xp: 160, element: ElementalType.Grass, level: 11, name: "Orc Warrior", hitSound: 'flesh_hit', hitboxRadius: 1.6, hitboxHeight: 3.0 };
            case MonsterTier.Tier4_Archer: return { meshFactory: this.createVoxelArcher.bind(this), hp: 100, damage: 40, speed: 3, range: 12, xp: 100, element: ElementalType.Fire, level: 14, name: "Dark Archer", hitSound: 'flesh_hit', hitboxRadius: 1.2, hitboxHeight: 2.5 };
            case MonsterTier.Tier4_Mage: return { meshFactory: this.createVoxelMage.bind(this), hp: 90, damage: 65, speed: 2.5, range: 10, xp: 120, element: ElementalType.Psychic, level: 15, name: "Corrupt Mage", hitSound: 'flesh_hit', hitboxRadius: 1.2, hitboxHeight: 2.5 };
            case MonsterTier.Boss_Golem: return { meshFactory: this.createVoxelGolem.bind(this), hp: 3000, damage: 120, speed: 1.5, range: 3.5, xp: 2000, element: ElementalType.Rock, level: 25, name: "Ancient Golem", hitSound: 'clink', hitboxRadius: 2.0, hitboxHeight: 5.0 };
            case MonsterTier.Boss_Dragon: return { meshFactory: this.createVoxelDragon.bind(this), hp: 5000, damage: 180, speed: 3, range: 5, xp: 5000, element: ElementalType.Fire, level: 30, name: "Infernal Dragon", hitSound: 'clink', hitboxRadius: 3.0, hitboxHeight: 5.0 };
            default: return null;
        }
    }

    private spawnMonsterPack(zone: ZoneConfig) {
        const definition = this.getMonsterDefinition(zone.tier);
        if (!definition) return;

        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * zone.radius;
        const cx = zone.centerX + Math.cos(angle) * r;
        const cz = zone.centerZ + Math.sin(angle) * r;

        for (let i = 0; i < zone.packSize; i++) {
            const container = new THREE.Group();
            const ox = (Math.random() - 0.5) * 5;
            const oz = (Math.random() - 0.5) * 5;
            container.position.set(cx + ox, 0, cz + oz);

            const mesh = definition.meshFactory();
            container.add(mesh);

            const hitbox = new THREE.Mesh(new THREE.CylinderGeometry(definition.hitboxRadius, definition.hitboxRadius, definition.hitboxHeight, 8), this.getMaterial('hitbox'));
            hitbox.position.y = definition.hitboxHeight / 2;
            container.add(hitbox);

            this.addTarget({
                type: TargetType.Monster,
                subType: zone.tier,
                mesh: container,
                hp: definition.hp,
                maxHp: definition.hp,
                damage: definition.damage,
                attackRange: definition.range,
                level: definition.level,
                elementalType: definition.element,
                hitColor: (zone.tier === MonsterTier.Boss_Golem || zone.tier === MonsterTier.Boss_Dragon) ? 0x90a4ae : 0xff0000,
                hitSound: definition.hitSound,
                xpValue: definition.xp,
                name: definition.name
            }, hitbox);
        }
    }

    public spawnHitParticles(position: THREE.Vector3, color: number) {
        // Skip half of particles in low FPS mode for performance
        if (this.lowFpsMode && Math.random() < 0.5) return;
        
        // Reduce particle count on mobile for better performance
        const particleCount = isMobile() ? 2 : 4;

        for (let i = 0; i < particleCount; i++) {
            // Use pooled particle instead of creating new mesh
            const mesh = this.getPooledParticle();
            if (!mesh) continue; // Pool exhausted, skip this particle

            // Update material color
            (mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
            
            mesh.position.copy(position);
            mesh.position.x += (Math.random() - 0.5);
            mesh.position.y += (Math.random() - 0.5);
            mesh.position.z += (Math.random() - 0.5);
            mesh.scale.setScalar(1);
            mesh.rotation.set(0, 0, 0);

            // Store velocity in userData to avoid creating new Vector3 each frame
            mesh.userData.velocityX = (Math.random() - 0.5) * 5;
            mesh.userData.velocityY = Math.random() * 5;
            mesh.userData.velocityZ = (Math.random() - 0.5) * 5;

            this.effects.push({
                mesh,
                startTime: this.clock.getElapsedTime(),
                duration: 0.6,
                update: (dt, elapsed) => {
                    // Update velocity with gravity
                    mesh.userData.velocityY -= 9.8 * dt;
                    
                    // Apply velocity directly (no Vector3 allocation)
                    mesh.position.x += mesh.userData.velocityX * dt;
                    mesh.position.y += mesh.userData.velocityY * dt;
                    mesh.position.z += mesh.userData.velocityZ * dt;
                    
                    mesh.rotation.x += dt * 5;
                    mesh.scale.setScalar(1 - (elapsed / 0.6));
                },
                removeOnComplete: true
            });

            // Return particle to pool when effect ends
            const duration = 0.6;
            setTimeout(() => this.releasePooledParticle(mesh), duration * 1000 + 50);
        }
    }

    public spawnLevelUpEffect(target: THREE.Object3D) {
        if (!target) return;
        const container = new THREE.Group();
        target.add(container);

        const radius = 0.35;
        const height = 2.0;
        const color = 0xfffae6;

        const geometry = new THREE.CylinderGeometry(radius, radius, height, 16, 1, true);
        geometry.translate(0, height / 2, 0);
        const material = new THREE.MeshBasicMaterial({
            color: color,
            transparent: true,
            opacity: 0.0,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending
        });
        const pillar = new THREE.Mesh(geometry, material);
        container.add(pillar);

        const ringGeo = new THREE.RingGeometry(radius, radius + 0.1, 32);
        const ringMat = new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.1;
        container.add(ring);

        const particles: { mesh: THREE.Mesh, speed: number, offset: THREE.Vector3 }[] = [];
        const particleCount = 6;
        const pMat = new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0 });

        for (let i = 0; i < particleCount; i++) {
            const particle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), pMat);
            const angle = Math.random() * Math.PI * 2;
            const r = Math.random() * radius * 0.8;
            const offsetX = Math.cos(angle) * r;
            const offsetZ = Math.sin(angle) * r;
            particle.position.set(offsetX, Math.random() * 0.5, offsetZ);
            container.add(particle);
            particles.push({ mesh: particle, speed: 1.0 + Math.random(), offset: new THREE.Vector3(offsetX, 0, offsetZ) });
        }

        this.effects.push({
            mesh: container,
            startTime: this.clock.getElapsedTime(),
            duration: 1.5,
            update: (dt, elapsed) => {
                const progress = elapsed / 1.5;
                let alpha = 0;
                if (progress < 0.2) alpha = progress / 0.2;
                else alpha = 1 - (progress - 0.2) / 0.8;

                material.opacity = alpha * 0.15;
                ringMat.opacity = alpha * 0.25;
                pillar.scale.set(1 + progress * 0.1, 1, 1 + progress * 0.1);
                ring.position.y = 0.1 + progress * (height * 0.8);
                ring.scale.setScalar(1 + progress * 0.5);

                particles.forEach((p, i) => {
                    p.mesh.position.y += p.speed * dt;
                    (p.mesh.material as THREE.MeshBasicMaterial).opacity = alpha * 0.5;
                    p.mesh.rotation.x += dt * 2;
                });
            },
            removeOnComplete: true
        });
    }

    public spawnHealEffect(target: THREE.Object3D) {
        if (!target) return;
        const container = new THREE.Group();
        target.add(container);

        const particleCount = 4;
        const pMat = new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true });
        const particles: { mesh: THREE.Mesh, speed: number }[] = [];

        for (let i = 0; i < particleCount; i++) {
            const p = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), pMat);
            p.position.set((Math.random() - 0.5), 0.5 + Math.random(), (Math.random() - 0.5));
            container.add(p);
            particles.push({ mesh: p, speed: 1 + Math.random() });
        }

        this.effects.push({
            mesh: container,
            startTime: this.clock.getElapsedTime(),
            duration: 1.0,
            update: (dt, elapsed) => {
                const alpha = 1 - (elapsed / 1.0);
                pMat.opacity = alpha;
                particles.forEach(p => {
                    p.mesh.position.y += p.speed * dt;
                });
            },
            removeOnComplete: true
        });
    }

    private handleLootDrop(target: Target) {
        const dropChance = 0.4;
        if (Math.random() > dropChance) return;

        const itemTypes: ElementalType[] = [
            ElementalType.Fire, ElementalType.Water, ElementalType.Grass,
            ElementalType.Electric, ElementalType.Rock, ElementalType.Psychic
        ];

        let dropElement: ElementalType;

        if (target.elementalType && target.elementalType !== ElementalType.Normal && Math.random() < 0.7) {
            dropElement = target.elementalType;
        } else {
            dropElement = itemTypes[Math.floor(Math.random() * itemTypes.length)];
        }

        const item: InventoryItem = {
            id: `talisman_${dropElement}_${Math.random().toString(36).substr(2, 9)}`,
            name: `${dropElement.charAt(0).toUpperCase() + dropElement.slice(1)} Talisman`,
            type: 'talisman',
            element: dropElement,
            count: 1,
            icon: ''
        };

        this.callbacks.onLootDrop(item);
    }

    public dealDamageToTarget(target: Target, damage: number, attackerType?: ElementalType) {
        if (!target || target.isDying) return;

        let modifier = 1.0;
        if (attackerType && target.elementalType) {
            modifier = getTypeEffectiveness(attackerType, target.elementalType);
        }

        const finalDamage = Math.max(1, Math.round(damage * modifier));
        const isCrit = modifier > 1.0;

        target.hp = Math.max(0, target.hp - finalDamage);

        this.spawnHitParticles(target.mesh.position.clone().add(new THREE.Vector3(0, 1, 0)), target.hitColor);
        const screenPos = this.worldToScreen(target.mesh.position, this.getTargetHeightOffset(target) - 0.5);
        this.callbacks.onDamageDealt(finalDamage, screenPos, 'enemy', isCrit);

        if (target.hitSound) this.audioManager.play(target.hitSound);
        if (isCrit) this.audioManager.play('flesh_hit', 1.5, 0.5);

        const originalPos = target.mesh.position.clone();
        this.effects.push({
            mesh: target.mesh,
            startTime: this.clock.getElapsedTime(),
            duration: 0.2,
            removeOnComplete: false,
            update: (dt, elapsed) => {
                if (!target.isDying) {
                    const shakeAmount = isCrit ? 0.4 : 0.2;
                    if (elapsed < 0.2) target.mesh.position.x = originalPos.x + (Math.random() - 0.5) * shakeAmount;
                    else target.mesh.position.copy(originalPos);
                }
            }
        });

        // Check if this is a PvP target (remote player's jelly)
        const isRemoteJelly = target.mesh.userData?.isRemote && target.mesh.userData?.id;
        if (this.isMultiplayer && isRemoteJelly) {
            // Send PvP damage to the other player
            Network.getInstance().sendPvPDamage({
                targetJellyId: target.mesh.userData.id,
                damage: finalDamage,
                attackerId: Network.getInstance().socket.id
            });
            // Don't process death locally for PvP - let the target player handle it
            return;
        }

        const entityId = target.mesh.userData?.entityId;
        if (this.isMultiplayer && entityId) {
            const actionType = target.type === TargetType.Monster ? 'monster_damage' : 'resource_damage';
            Network.getInstance().sendPlayerAction({
                type: actionType,
                targetId: entityId,
                amount: finalDamage,
                element: attackerType
            });
            return;
        }

        if (target.hp <= 0) {
            target.hp = 0;
            this.removeTarget(target);
            if (target.type === TargetType.Monster) {
                this.callbacks.onXPGained(target.xpValue);
                this.handleLootDrop(target);
                if (target.subType === MonsterTier.Boss_Golem || target.subType === MonsterTier.Boss_Dragon) {
                    this.handleLootDrop(target);
                    this.handleLootDrop(target);
                }
            } else if (target.resourceType) {
                this.callbacks.onResourceGained(target.resourceType, 10);
            }
        }
    }

    public removeTarget(targetToRemove: Target, options?: { skipRespawn?: boolean }) {
        if (targetToRemove.isDying) return;
        targetToRemove.isDying = true;

        if (this.selectedTarget?.id === targetToRemove.id) {
            this.selectedTarget = null;
            this.callbacks.onTargetInfoUpdate(null);
        }

        this.targets = this.targets.filter(target => target.id !== targetToRemove.id);
        // Remove hitbox from raycast list
        const hitbox = this.hitboxMeshes.find(h => h.userData.target?.id === targetToRemove.id);
        if (hitbox) {
            this.hitboxMeshes = this.hitboxMeshes.filter(h => h !== hitbox);
        }

        this.effects = this.effects.filter(e => e.mesh !== targetToRemove.mesh);

        this.jellies.forEach(jelly => {
            if (jelly.getTarget()?.id === targetToRemove.id) jelly.clearTargetAndGoIdle();
        });

        const duration = 0.8;
        this.effects.push({
            mesh: targetToRemove.mesh,
            startTime: this.clock.getElapsedTime(),
            duration: duration,
            update: (dt, elapsed) => {
                if (!targetToRemove.mesh) return;
                const progress = Math.min(elapsed / duration, 1);
                targetToRemove.mesh.position.y = -progress * 2;
                targetToRemove.mesh.scale.setScalar(1 - progress);
            },
            removeOnComplete: true
        });

        setTimeout(() => {
            if (targetToRemove.mesh) {
                targetToRemove.mesh.visible = false;
                this.disposeObject(targetToRemove.mesh);
            }
        }, (duration + 0.1) * 1000);

        this.audioManager.play('resource_depleted');

        if (!options?.skipRespawn && targetToRemove.resourceType) {
            setTimeout(() => {
                if (targetToRemove.resourceType === ResourceType.Gold) this.createTargets(ResourceType.Gold, 1, this.createVoxelGold.bind(this), 100, 0xFFD700, 'clink', 'Gold Vein');
                else if (targetToRemove.resourceType === ResourceType.Wood) this.createTargets(ResourceType.Wood, 1, this.createVoxelTree.bind(this), 150, 0x5D4037, 'chop', 'Ancient Tree');
                else if (targetToRemove.resourceType === ResourceType.Crystal) this.createTargets(ResourceType.Crystal, 1, this.createVoxelCrystal.bind(this), 200, 0xB388FF, 'crystal_hit', 'Mystic Crystal');
            }, 5000);
        }
    }

    public reviveJellies() {
        this.jellies.forEach(j => j.revive());
    }

    public healJellies() {
        this.jellies.forEach(j => {
            if (j.hp > 0) {
                j.hp = j.maxHp;
                this.callbacks.onJellyHpChange(j.id, j.hp, j.maxHp);
                this.spawnHealEffect(j.mesh);
            }
        });
        this.audioManager.play('level_up');
    }

    public healJelly(jellyId: number, percentage: number) {
        const jelly = this.jellies.find(j => j.id === jellyId);
        if (!jelly || jelly.hp <= 0) return false;

        const healAmount = Math.floor(jelly.maxHp * percentage);
        jelly.hp = Math.min(jelly.maxHp, jelly.hp + healAmount);

        this.callbacks.onJellyHpChange(jelly.id, jelly.hp, jelly.maxHp);
        this.spawnHealEffect(jelly.mesh);

        const screenPos = this.worldToScreen(jelly.mesh.position, 1.5);
        this.callbacks.onDamageDealt(healAmount, screenPos, 'heal', false);
        this.audioManager.play('level_up', 2.0);
        return true;
    }

    public tryUseItem(itemId: string, jellyId: number): boolean {
        const jelly = this.jellies.find(j => j.id === jellyId);
        if (!jelly || jelly.hp <= 0) return false;

        if (itemId.startsWith('talisman_')) {
            const parts = itemId.split('_');
            const typeStr = parts[1] as ElementalType;
            return jelly.tryUpgradeAbility(typeStr);
        }
        return false;
    }

    private onWindowResize = () => {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
    }

    private onPointerMove = (event: PointerEvent) => {
        // Use canvas bounds for accurate coordinate calculation (fixes mobile offset)
        const rect = this.canvas.getBoundingClientRect();
        this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

        if (this.longPressTimer && (event.pointerType === 'touch' || event.pointerType === 'pen')) {
            const moveThreshold = 25; // Increased from 15 for better fat-finger tolerance
            if (Math.abs(event.clientX - this.touchStartX) > moveThreshold || Math.abs(event.clientY - this.touchStartY) > moveThreshold) {
                this.cancelLongPress();
                this.isTouchDragging = true;
            }
        }
    };

    public selectJellies(ids: number[] | 'all') {
        if (ids === 'all') this.selectedJellies = [...this.jellies.filter(j => j.hp > 0)];
        else this.selectedJellies = this.jellies.filter(j => ids.includes(j.id) && j.hp > 0);

        this.jellies.forEach(j => j.isSelected = this.selectedJellies.includes(j));
        this.callbacks.onSelectionChange(this.selectedJellies.map(j => j.id));
    }

    public toggleJellySelection(id: number) {
        const jelly = this.jellies.find(j => j.id === id);
        if (!jelly || jelly.hp <= 0) return;
        const index = this.selectedJellies.indexOf(jelly);
        if (index > -1) { this.selectedJellies.splice(index, 1); jelly.isSelected = false; }
        else { this.selectedJellies.push(jelly); jelly.isSelected = true; }
        this.callbacks.onSelectionChange(this.selectedJellies.map(j => j.id));
    }

    public toggleSelectAll() {
        const livingJellies = this.jellies.filter(j => j.hp > 0);
        if (livingJellies.length === 0) return;
        if (this.selectedJellies.length === livingJellies.length) {
            this.selectedJellies.forEach(j => j.isSelected = false);
            this.selectedJellies = [];
        } else {
            this.selectedJellies = [...livingJellies];
            this.selectedJellies.forEach(j => j.isSelected = true);
        }
        this.callbacks.onSelectionChange(this.selectedJellies.map(j => j.id));
    }

    private onKeyDown = (event: KeyboardEvent) => {
        switch (event.key) {
            case '1': this.toggleJellySelection(0); break;
            case '2': this.toggleJellySelection(1); break;
            case '3': this.toggleJellySelection(2); break;
            case 'a': case 'A': this.toggleSelectAll(); break;
            case 'p': case 'P': this.togglePerfOverlay(); break;
        }
    };

    private onPointerDown = (event: PointerEvent) => {
        this.onPointerMove(event);
        this.updateHover();

        if (event.pointerType === 'mouse') {
            if (event.button === 0) {
                this.handleLeftClick();
            } else if (event.button === 2) {
                this.handleRightClick();
            }
            return;
        }

        this.isTouchDragging = false;
        this.isLongPress = false;
        this.touchStartX = event.clientX;
        this.touchStartY = event.clientY;

        this.longPressTimer = setTimeout(() => {
            this.isLongPress = true;
            this.handleLeftClick();
            if (navigator.vibrate) navigator.vibrate(50);
            this.longPressTimer = null;
        }, 500);
    };

    private onPointerUp = (event: PointerEvent) => {
        if (event.pointerType === 'mouse') return;

        this.cancelLongPress();

        if (!this.isLongPress && !this.isTouchDragging) {
            this.handleRightClick();
        }
        this.isLongPress = false;
    };

    private cancelLongPress() {
        if (this.longPressTimer) {
            clearTimeout(this.longPressTimer);
            this.longPressTimer = null;
        }
    }

    private handleLeftClick() {
        if (this.hoveredTarget) {
            this.selectedTarget = this.hoveredTarget;
            this.callbacks.onTargetInfoUpdate(this.selectedTarget);
        } else {
            this.raycaster.setFromCamera(this.pointer, this.camera);
            const intersectionPoint = new THREE.Vector3();
            if (this.raycaster.ray.intersectPlane(this.groundPlane, intersectionPoint)) {
                this.selectedTarget = null;
                this.callbacks.onTargetInfoUpdate(null);
            }
        }
    }

    private handleRightClick() {
        if (this.selectedJellies.length === 0) return;

        if (this.hoveredTarget) {
            this.selectedJellies.forEach(jelly => jelly.setInteractionTarget(this.hoveredTarget!));
            this.selectedTarget = this.hoveredTarget;
            this.callbacks.onTargetInfoUpdate(this.selectedTarget);

            const ring = this.targetIndicator.clone();
            ring.userData.keepGeometry = true;
            ring.position.copy(this.hoveredTarget.mesh.position);
            ring.position.y = 0.5;
            ring.scale.set(0, 0, 0);
            ring.visible = true;
            ring.material = (ring.material as THREE.Material).clone();
            (ring.material as THREE.MeshBasicMaterial).color.setHex(0xff0000);
            this.scene.add(ring);

            this.effects.push({
                mesh: ring,
                startTime: this.clock.getElapsedTime(),
                duration: 0.5,
                update: (dt, elapsed) => {
                    const scale = elapsed * 4;
                    ring.scale.set(scale, scale, scale);
                    if (ring.material instanceof THREE.MeshBasicMaterial) ring.material.opacity = 0.8 * (1 - (elapsed / 0.5));
                },
                removeOnComplete: true
            });

        } else {
            this.raycaster.setFromCamera(this.pointer, this.camera);
            const intersectionPoint = new THREE.Vector3();
            if (this.raycaster.ray.intersectPlane(this.groundPlane, intersectionPoint)) {
                this.selectedJellies.forEach((jelly, i) => {
                    const angle = (i / this.selectedJellies.length) * Math.PI * 2;
                    const offset = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)).multiplyScalar(1.5);
                    jelly.moveTo(intersectionPoint.clone().add(offset));
                });

                const marker = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.3, 16), new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true }));
                marker.rotation.x = -Math.PI / 2;
                marker.position.copy(intersectionPoint);
                marker.position.y = 0.1;
                this.scene.add(marker);
                this.effects.push({
                    mesh: marker,
                    startTime: this.clock.getElapsedTime(),
                    duration: 0.5,
                    update: (dt, elapsed) => { marker.scale.multiplyScalar(1 - dt); },
                    removeOnComplete: true
                });
            }
        }
    }

    private updateHover() {
        this.raycaster.setFromCamera(this.pointer, this.camera);
        // OPTIMIZATION: Raycast against simplified hitboxes only
        const intersects = this.raycaster.intersectObjects(this.hitboxMeshes, false);

        let foundTarget: Target | null = null;
        if (intersects.length > 0) {
            // userData is on the hitbox mesh itself
            if (intersects[0].object.userData.target) {
                foundTarget = intersects[0].object.userData.target;
            }
        }

        this.hoveredTarget = foundTarget;
        if (this.hoveredTarget && this.hoveredTarget.hp > 0 && !this.hoveredTarget.isDying) {
            this.hoverIndicator.visible = true;
            this.hoverIndicator.position.copy(this.hoveredTarget.mesh.position);
            this.hoverIndicator.position.y = 0.2;
            this.canvas.style.cursor = 'pointer';
        } else {
            this.hoverIndicator.visible = false;
            this.canvas.style.cursor = 'default';
        }
    }

    public worldToScreen(position: THREE.Vector3, yOffset = 0) {
        const pos = position.clone();
        pos.y += yOffset;
        pos.project(this.camera);
        return {
            x: (pos.x * .5 + .5) * this.canvas.clientWidth,
            y: (pos.y * -.5 + .5) * this.canvas.clientHeight,
        };
    }

    private getTargetHeightOffset(target: Target): number {
        if (target.type === TargetType.Resource) return 2.5;

        if (target.subType === MonsterTier.Boss_Golem || target.subType === MonsterTier.Boss_Dragon) return 6.0;

        switch (target.subType) {
            case MonsterTier.Tier1_Spider: return 1.2;
            case MonsterTier.Tier1_Goblin: return 1.8;
            case MonsterTier.Tier2_Wolf: return 2.0;
            case MonsterTier.Tier2_Skeleton: return 2.2;
            case MonsterTier.Tier3_Bear: return 2.5;
            case MonsterTier.Tier3_Orc: return 2.8;
            case MonsterTier.Tier4_Archer: return 2.2;
            case MonsterTier.Tier4_Mage: return 2.5;
            default: return 1.5;
        }
    }

    private updateTargetsOnScreen() {
        // Optimization: Only run heavy projection logic every N frames
        if (this.frameCount % this.UI_UPDATE_INTERVAL !== 0) return;

        const targetsOnScreen: TargetScreenData[] = [];
        const width = this.canvas.clientWidth;
        const height = this.canvas.clientHeight;
        const margin = 50; // Buffer around screen edges

        // Optimization: Filter visibility before creating objects for React
        for (const target of this.targets) {
            if (target.hp <= 0 || target.isDying) continue;
            if (this.isMultiplayer && target.mesh.visible === false) continue;

            const offset = this.getTargetHeightOffset(target);
            const screenPosition = this.worldToScreen(target.mesh.position, offset);

            // Simple AABB check for screen bounds
            if (screenPosition.x > -margin && screenPosition.x < width + margin &&
                screenPosition.y > -margin && screenPosition.y < height + margin) {

                targetsOnScreen.push({
                    ...target,
                    screenPosition,
                    isVisible: true
                });
            }
        }
        this.callbacks.onTargetsUpdate(targetsOnScreen);
    }

    private updateEnemyAI(deltaTime: number) {
        const livingJellies = this.jellies.filter(j => j.hp > 0);
        if (livingJellies.length === 0) return;

        const enemies = this.targets.filter(t => t.type === TargetType.Monster && t.hp > 0 && !t.isDying);

        for (const enemy of enemies) {
            // Optimization: Simple distance culling for AI logic
            // Calculate distance to nearest jelly
            let minDistance = Infinity;
            let closestJelly: Jelly | null = null;

            for (const jelly of livingJellies) {
                const d = enemy.mesh.position.distanceToSquared(jelly.mesh.position);
                if (d < minDistance) {
                    minDistance = d;
                    closestJelly = jelly;
                }
            }

            // 4000 = 63 units squared. If further than 60 units, AI sleeps.
            if (minDistance > 4000) continue;

            const realDist = Math.sqrt(minDistance);

            const attackSpeed = 1.5;
            const attackAnimDuration = 0.5;

            enemy.mesh.userData.attackCooldown = (enemy.mesh.userData.attackCooldown || 0) - deltaTime;

            const isBoss = enemy.subType === MonsterTier.Boss_Golem || enemy.subType === MonsterTier.Boss_Dragon;
            const aggroRange = isBoss ? 45 : 20;

            if (closestJelly && realDist < aggroRange) {
                if (realDist > enemy.attackRange) {
                    const direction = closestJelly.mesh.position.clone().sub(enemy.mesh.position).normalize();
                    enemy.mesh.position.add(direction.multiplyScalar(enemy.subType === MonsterTier.Boss_Golem ? 2.5 * deltaTime : 2.5 * deltaTime));
                    // Instant facing direction when moving (eyes on +Z, add PI)
                    enemy.mesh.rotation.y = Math.atan2(direction.x, direction.z) + Math.PI;
                } else if (enemy.mesh.userData.attackCooldown <= 0) {
                    // Face target instantly when starting attack (eyes on +Z, add PI)
                    const dx = closestJelly.mesh.position.x - enemy.mesh.position.x;
                    const dz = closestJelly.mesh.position.z - enemy.mesh.position.z;
                    enemy.mesh.rotation.y = Math.atan2(dx, dz) + Math.PI;
                    
                    enemy.mesh.userData.isAttacking = true;
                    enemy.mesh.userData.attackTime = 0;
                    enemy.mesh.userData.damageDealt = false;
                    enemy.mesh.userData.attackCooldown = attackSpeed;
                    enemy.mesh.userData.attackTarget = closestJelly;
                    
                    // Play monster attack animation using shared helper
                    if (enemy.subType) {
                        this.playMonsterAttackEffect(enemy.mesh as THREE.Group, enemy.subType as MonsterTier, closestJelly.mesh.position);
                    }
                }
            }

            if (enemy.mesh.userData.isAttacking) {
                enemy.mesh.userData.attackTime += deltaTime;
                const attackProgress = enemy.mesh.userData.attackTime / attackAnimDuration;
                const attackTarget = enemy.mesh.userData.attackTarget as Jelly | null;

                if (attackProgress > 0.5 && !enemy.mesh.userData.damageDealt && attackTarget && attackTarget.hp > 0) {
                    enemy.mesh.userData.damageDealt = true;
                    if (enemy.subType === MonsterTier.Tier4_Archer || enemy.subType === MonsterTier.Tier4_Mage) {
                        this.createArrow(enemy.mesh.position.clone().add(new THREE.Vector3(0, 1, 0)), attackTarget, enemy.damage);
                    } else {
                        attackTarget.takeDamage(enemy.damage);
                        const screenPos = this.worldToScreen(attackTarget.mesh.position, 1);
                        this.callbacks.onDamageDealt(enemy.damage, screenPos, 'player', false);
                    }
                }

                // Animation is handled by playMonsterAttackEffect, just track completion
                if (attackProgress >= 1) {
                    enemy.mesh.userData.isAttacking = false;
                    enemy.mesh.userData.attackTarget = null;
                }
            }
        }
    }

    private createArrow(start: THREE.Vector3, targetJelly: Jelly, damage: number) {
        const geo = new THREE.BoxGeometry(0.1, 0.1, 0.5);
        const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.copy(start);
        this.scene.add(mesh);

        this.effects.push({
            mesh,
            startTime: this.clock.getElapsedTime(),
            duration: 1.0,
            update: (dt, elapsed) => {
                if (jellyIsDead(targetJelly)) { mesh.visible = false; return; }

                const dir = targetJelly.mesh.position.clone().add(new THREE.Vector3(0, 0.5, 0)).sub(mesh.position).normalize();
                mesh.position.add(dir.multiplyScalar(15 * dt));
                mesh.lookAt(targetJelly.mesh.position.clone().add(new THREE.Vector3(0, 0.5, 0)));

                if (mesh.position.distanceTo(targetJelly.mesh.position) < 0.5) {
                    targetJelly.takeDamage(damage);
                    this.spawnHitParticles(targetJelly.mesh.position, 0xff0000);
                    const screenPos = this.worldToScreen(targetJelly.mesh.position, 1);
                    this.callbacks.onDamageDealt(damage, screenPos, 'player', false);
                    mesh.visible = false;
                    this.effects.forEach(e => { if (e.mesh === mesh) e.duration = 0; });
                }
            },
            removeOnComplete: true
        });

        function jellyIsDead(j: Jelly) { return j.hp <= 0; }
    }

    public castMeteor(targetPosition: THREE.Vector3, level: number) {
        const meteorHeight = 20;
        const impactDuration = 0.8;
        const baseDamage = 80;
        const damage = baseDamage * (1 + (level - 1) * 0.5);
        const radius = 5 * (1 + (level - 1) * 0.1);

        const scale = 0.5 + (level * 0.15);
        // P level (3) gets hotter color
        const color = level >= 3 ? 0xFF4500 : (level >= 2 ? 0xD50000 : 0xFF5722);

        this.audioManager.play('magic_cast', 0.8);

        const meteorGeo = new THREE.SphereGeometry(scale, 8, 8);
        const meteorMat = new THREE.MeshBasicMaterial({ color: color });
        const meteor = new THREE.Mesh(meteorGeo, meteorMat);
        meteor.position.copy(targetPosition);
        meteor.position.y = meteorHeight;
        this.scene.add(meteor);

        const indicatorGeo = new THREE.RingGeometry(0.5, radius, 32);
        const indicatorMat = new THREE.MeshBasicMaterial({ color: 0xff5722, transparent: true, opacity: 0.3, side: THREE.DoubleSide });
        const indicator = new THREE.Mesh(indicatorGeo, indicatorMat);
        indicator.position.copy(targetPosition);
        indicator.position.y = 0.1;
        indicator.rotation.x = Math.PI / 2;
        this.scene.add(indicator);

        let trailTimer = 0;

        this.effects.push({
            mesh: meteor,
            startTime: this.clock.getElapsedTime(),
            duration: impactDuration,
            update: (dt, elapsed) => {
                const progress = elapsed / impactDuration;
                meteor.position.y = meteorHeight * (1 - progress);
                indicator.scale.setScalar(progress);

                // Spectacular Detail: Trail Effect (reduced on mobile for performance)
                trailTimer += dt;
                // Faster trail for P level (3) to make it "bigger"/denser - but reduce on mobile
                const mobile = isMobile();
                const emissionRate = mobile ? 0.1 : (level >= 3 ? 0.02 : 0.05);

                if (trailTimer > emissionRate) {
                    trailTimer = 0;
                    // Spawn smoke/fire particles behind
                    // Level 3+ = Red "melting" trail. Lower levels = Grey smoke.
                    const trailColor = level >= 3 ? 0xFF2200 : 0x555555;
                    this.spawnHitParticles(meteor.position.clone(), trailColor);
                }
            },
            removeOnComplete: true
        });

        setTimeout(() => {
            this.audioManager.play('fireball', 1.0);
            this.disposeObject(indicator);

            const enemies = this.targets.filter(t => t.hp > 0 && !t.isDying && t.mesh.position.distanceTo(targetPosition) <= radius);
            enemies.forEach(e => this.dealDamageToTarget(e, damage, ElementalType.Fire));

            // Explosion particles
            for (let i = 0; i < (8 * level); i++) {
                this.spawnHitParticles(targetPosition, color);
            }

            // Spectacular Detail: Level 3 Gold/Lava Burst (DESKTOP ONLY for performance)
            if (level >= 3 && !isMobile()) {
                for (let i = 0; i < 12; i++) {
                    setTimeout(() => {
                        const offset = new THREE.Vector3((Math.random() - 0.5) * radius, 0, (Math.random() - 0.5) * radius);
                        this.spawnHitParticles(targetPosition.clone().add(offset), 0xFF4500); // Lava splash
                    }, i * 30);
                }
            }

            // Afterburn damage
            if (level >= 3) {
                setTimeout(() => {
                    enemies.forEach(e => { if (e.hp > 0) this.dealDamageToTarget(e, damage * 0.3, ElementalType.Fire); });
                }, 500);
            }

        }, impactDuration * 1000);
    }

    public castTsunami(originVector: THREE.Vector3, level: number) {
        const origin = originVector.clone();
        const maxRadius = 5 + (level * 1.5);
        const duration = 1.5;
        const pushForce = 5 + level;
        const healAmount = 40 * level;
        const damage = 20 * level;

        this.audioManager.play('magic_cast', 0.5);

        const group = new THREE.Group();
        this.scene.add(group);

        const ringGeo = new THREE.RingGeometry(0.5, 1.0, 32);
        const ringMat = new THREE.MeshBasicMaterial({ color: 0x00bcd4, transparent: true, opacity: 0.6, side: THREE.DoubleSide });
        const ring1 = new THREE.Mesh(ringGeo, ringMat);
        ring1.rotation.x = -Math.PI / 2;
        ring1.position.copy(origin);
        ring1.position.y = 0.1;
        group.add(ring1);

        // Spectacular Detail: Level 3+ gets double rings and foam
        let ring2: THREE.Mesh;
        if (level >= 2) {
            ring2 = new THREE.Mesh(ringGeo, ringMat.clone());
            ring2.rotation.x = -Math.PI / 2;
            ring2.position.copy(origin);
            ring2.position.y = 0.1;
            group.add(ring2);
        }

        let enemiesHit: number[] = [];
        let alliesHealed = false;
        let foamTimer = 0;

        this.effects.push({
            mesh: group,
            startTime: this.clock.getElapsedTime(),
            duration: duration,
            update: (dt, elapsed) => {
                const progress = elapsed / duration;
                const currentRadius = 1 + progress * maxRadius;

                ring1.scale.setScalar(currentRadius);
                ring1.material.opacity = 0.6 * (1 - progress);

                if (ring2) {
                    const delay = 0.2;
                    if (elapsed > delay) {
                        const prog2 = (elapsed - delay) / (duration - delay);
                        ring2.scale.setScalar(1 + prog2 * maxRadius);
                        (ring2.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - prog2);
                    } else {
                        ring2.scale.setScalar(0);
                    }
                }

                // Spectacular Detail: Foam Particles at edge (DESKTOP ONLY for performance)
                if (level >= 3 && !isMobile()) {
                    foamTimer += dt;
                    if (foamTimer > 0.05) {
                        foamTimer = 0;
                        const angle = Math.random() * Math.PI * 2;
                        const r = currentRadius * 0.95;
                        const pPos = new THREE.Vector3(origin.x + Math.cos(angle) * r, 0, origin.z + Math.sin(angle) * r);
                        this.spawnHitParticles(pPos, 0xFFFFFF); // White foam
                    }
                }

                if (!alliesHealed && elapsed > 0.1) {
                    alliesHealed = true;
                    this.jellies.forEach(j => {
                        if (j.hp > 0 && j.mesh.position.distanceTo(origin) < maxRadius) {
                            this.healJelly(j.id, 0);
                            j.hp = Math.min(j.maxHp, j.hp + healAmount);
                            this.callbacks.onJellyHpChange(j.id, j.hp, j.maxHp);
                            this.spawnHealEffect(j.mesh);
                            const pos = this.worldToScreen(j.mesh.position, 1.5);
                            this.callbacks.onDamageDealt(healAmount, pos, 'heal', false);
                        }
                    });
                }

                const enemies = this.targets.filter(t => t.hp > 0 && !t.isDying);
                enemies.forEach(e => {
                    const dist = e.mesh.position.distanceTo(origin);
                    if (dist < currentRadius + 1 && dist > currentRadius - 2 && !enemiesHit.includes(e.id)) {
                        enemiesHit.push(e.id);
                        const dir = e.mesh.position.clone().sub(origin);
                        dir.y = 0; dir.normalize();
                        e.mesh.position.add(dir.multiplyScalar(pushForce));
                        this.dealDamageToTarget(e, damage, ElementalType.Water);
                    }
                });
            },
            removeOnComplete: true
        });
    }

    public castRazorLeaf(jelly: Jelly, level: number) {
        const duration = 4.0 + level;
        const radius = 3.5 + (level * 0.4);
        const damage = 15 * level;
        const tickRate = 0.5;
        let lastTick = 0;

        this.audioManager.play('sword_swing', 1.5);

        const container = new THREE.Group();
        this.scene.add(container);

        // More leaves and larger base size for visibility
        const leafCount = 10 + (level * 5);
        const leaves: THREE.Mesh[] = [];

        // Level 3 (P) gets a glowing aura ring (DESKTOP ONLY for performance)
        const mobile = isMobile();
        let auraRing: THREE.Mesh | null = null;
        if (level >= 3 && !mobile) {
            const auraGeo = new THREE.RingGeometry(radius - 0.5, radius + 0.5, 32);
            const auraMat = new THREE.MeshBasicMaterial({ 
                color: 0x7CFC00, // Lawn green glow
                transparent: true, 
                opacity: 0.4,
                side: THREE.DoubleSide
            });
            auraRing = new THREE.Mesh(auraGeo, auraMat);
            auraRing.rotation.x = -Math.PI / 2;
            auraRing.position.y = 0.1;
            container.add(auraRing);
        }

        // Level 3 (P) gets sparkle particles that orbit independently (DESKTOP ONLY)
        const sparkles: THREE.Mesh[] = [];
        if (level >= 3 && !mobile) {
            const sparkleMat = new THREE.MeshBasicMaterial({ color: 0xFFFF00 }); // Bright yellow
            const sparkleGeo = new THREE.BoxGeometry(0.08, 0.08, 0.08);
            for (let i = 0; i < 12; i++) {
                const sparkle = new THREE.Mesh(sparkleGeo, sparkleMat.clone());
                sparkle.userData.orbitOffset = Math.random() * Math.PI * 2;
                sparkle.userData.orbitSpeed = 5 + Math.random() * 3;
                sparkle.userData.heightOffset = Math.random() * 1.5;
                container.add(sparkle);
                sparkles.push(sparkle);
            }
        }

        for (let i = 0; i < leafCount; i++) {
            // Increased base size (0.5 start instead of 0.3)
            const scaleMult = 0.5 + (level * 0.2);
            const leaf = new THREE.Mesh(new THREE.BoxGeometry(scaleMult, 0.05, 0.2 * scaleMult), this.getMaterial('leaves'));
            leaf.userData.keepGeometry = true;
            container.add(leaf);
            leaves.push(leaf);
        }

        this.effects.push({
            mesh: container,
            startTime: this.clock.getElapsedTime(),
            duration: duration,
            update: (dt, elapsed) => {
                if (!jelly.mesh || jelly.hp <= 0) { container.visible = false; return; }
                container.position.copy(jelly.mesh.position);

                // Animate leaves
                leaves.forEach((leaf, i) => {
                    const angle = elapsed * (3 + level) + (i / leaves.length) * Math.PI * 2;
                    const r = radius + Math.sin(elapsed * 5 + i) * 0.5;
                    leaf.position.set(Math.cos(angle) * r, 1 + Math.sin(angle * 2) * 0.5, Math.sin(angle) * r);
                    leaf.rotation.y = angle;
                    leaf.rotation.z += dt * 5;
                });

                // Level 3 (P) spectacular effects
                if (level >= 3) {
                    // Pulse the aura ring
                    if (auraRing) {
                        const pulse = 1 + Math.sin(elapsed * 8) * 0.15;
                        auraRing.scale.setScalar(pulse);
                        (auraRing.material as THREE.MeshBasicMaterial).opacity = 0.3 + Math.sin(elapsed * 6) * 0.15;
                    }
                    
                    // Animate sparkles in opposite orbit direction
                    sparkles.forEach((sparkle, i) => {
                        const angle = -elapsed * sparkle.userData.orbitSpeed + sparkle.userData.orbitOffset;
                        const r = radius * 0.7 + Math.sin(elapsed * 3 + i) * 0.8;
                        sparkle.position.set(
                            Math.cos(angle) * r, 
                            0.5 + sparkle.userData.heightOffset + Math.sin(elapsed * 4 + i) * 0.3, 
                            Math.sin(angle) * r
                        );
                        // Sparkle flash effect
                        const flash = Math.sin(elapsed * 15 + i * 2) > 0.7;
                        (sparkle.material as THREE.MeshBasicMaterial).color.setHex(flash ? 0xFFFFFF : 0xFFFF00);
                        sparkle.scale.setScalar(flash ? 1.5 : 1);
                    });
                    
                    // Spawn trail particles from leaves (less frequent on mobile)
                    const trailChance = mobile ? 0.05 : 0.25;
                    if (Math.random() < trailChance) {
                        const randomLeaf = leaves[Math.floor(Math.random() * leaves.length)];
                        this.spawnHitParticles(randomLeaf.getWorldPosition(new THREE.Vector3()), 0xCDDC39);
                    }
                }

                lastTick += dt;
                if (lastTick >= tickRate) {
                    lastTick = 0;
                    const enemies = this.targets.filter(t => t.hp > 0 && !t.isDying && t.mesh.position.distanceTo(jelly.mesh.position) <= radius);
                    enemies.forEach(e => {
                        this.dealDamageToTarget(e, damage, ElementalType.Grass);
                        this.spawnHitParticles(e.mesh.position, 0x4caf50);
                    });
                }
            },
            removeOnComplete: true
        });
    }

    public castLightningUltimate(jelly: Jelly, level: number) {
        const range = 10 + (level * 2);
        const damage = 80 * level;
        const targetCount = 2 + level;

        this.audioManager.play('magic_cast', 2.0);

        const castWave = () => {
            let enemies = this.targets.filter(t => t.hp > 0 && !t.isDying && t.mesh.position.distanceTo(jelly.mesh.position) <= range);
            enemies.sort((a, b) => a.mesh.position.distanceToSquared(jelly.mesh.position) - b.mesh.position.distanceToSquared(jelly.mesh.position));

            const targets = enemies.slice(0, targetCount);
            if (targets.length === 0) return;

            targets.forEach((enemy, i) => {
                setTimeout(() => {
                    if (!enemy.mesh || enemy.hp <= 0) return;
                    this.createBolt(jelly.mesh.position, enemy.mesh.position, level);
                    this.dealDamageToTarget(enemy, damage, ElementalType.Electric);
                    // Spectacular Detail: Intense sparks at hit location
                    if (level >= 3) {
                        for (let k = 0; k < 5; k++) this.spawnHitParticles(enemy.mesh.position, 0xFFD700);
                    } else {
                        this.spawnHitParticles(enemy.mesh.position, 0xffeb3b);
                    }
                }, i * 80);
            });
        };

        castWave();
        setTimeout(castWave, 350);
    }

    private createBolt(start: THREE.Vector3, end: THREE.Vector3, level: number) {
        const points: THREE.Vector3[] = [];
        const segments = 6;
        const displacement = 0.5 * level;

        points.push(start.clone().add(new THREE.Vector3(0, 1, 0)));
        for (let i = 1; i < segments; i++) {
            const lerp = start.clone().lerp(end, i / segments);
            lerp.x += (Math.random() - 0.5) * displacement;
            lerp.y += (Math.random() - 0.5) * displacement + 1;
            lerp.z += (Math.random() - 0.5) * displacement;
            points.push(lerp);
        }
        points.push(end.clone().add(new THREE.Vector3(0, 0.5, 0)));

        const container = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({ color: level >= 3 ? 0xFFC107 : 0xffeb3b });

        // Spectacular Detail: Volumetric glow for high level (DESKTOP ONLY for performance)
        if (level >= 3 && !isMobile()) {
            const glowMat = new THREE.MeshBasicMaterial({ color: 0xFFEB3B, transparent: true, opacity: 0.3 });
            for (let i = 0; i < points.length - 1; i++) {
                const p1 = points[i];
                const p2 = points[i + 1];
                const dist = p1.distanceTo(p2);
                const thickness = 0.2; // Thicker glow
                const geo = new THREE.BoxGeometry(thickness, thickness, dist);
                const mesh = new THREE.Mesh(geo, glowMat);
                mesh.position.copy(p1).lerp(p2, 0.5);
                mesh.lookAt(p2);
                container.add(mesh);
            }
        }

        for (let i = 0; i < points.length - 1; i++) {
            const p1 = points[i];
            const p2 = points[i + 1];
            const dist = p1.distanceTo(p2);
            // Fix: Thinner core line for elegance
            const thickness = 0.05;
            const geo = new THREE.BoxGeometry(thickness, thickness, dist);
            const mesh = new THREE.Mesh(geo, mat);
            mesh.position.copy(p1).lerp(p2, 0.5);
            mesh.lookAt(p2);
            container.add(mesh);
        }

        this.scene.add(container);
        this.effects.push({
            mesh: container,
            startTime: this.clock.getElapsedTime(),
            duration: 0.3,
            update: (dt, elapsed) => { container.visible = Math.floor(elapsed * 20) % 2 === 0; },
            removeOnComplete: true
        });
    }

    public castEarthShatter(origin: THREE.Vector3, level: number) {
        const radius = 6 + (level);
        const damage = 40 * level;

        this.audioManager.play('resource_depleted', 0.5);

        const enemies = this.targets.filter(t => t.hp > 0 && !t.isDying && t.mesh.position.distanceTo(origin) <= radius);

        // Spectacular Detail: Ground debris particles (DESKTOP ONLY for performance)
        if (level >= 3 && !isMobile()) {
            for (let i = 0; i < 8; i++) {
                const r = Math.random() * radius;
                const angle = Math.random() * Math.PI * 2;
                const pos = origin.clone().add(new THREE.Vector3(Math.cos(angle) * r, 0.5, Math.sin(angle) * r));
                // Brown debris
                this.spawnHitParticles(pos, 0x5D4037);
            }
        }

        enemies.forEach(enemy => {
            this.dealDamageToTarget(enemy, damage, ElementalType.Rock);
            enemy.debuffs?.push({ type: 'stun', endTime: this.clock.getElapsedTime() + 3.0 });

            const spike = new THREE.Mesh(new THREE.ConeGeometry(0.5 * level, 2 * level, 4), this.getMaterial('stone'));
            spike.userData.keepGeometry = true;
            spike.position.copy(enemy.mesh.position);
            spike.position.y = -1;
            this.scene.add(spike);

            // Dust effect at spike base
            this.spawnHitParticles(enemy.mesh.position, 0x757575);

            this.effects.push({
                mesh: spike,
                startTime: this.clock.getElapsedTime(),
                duration: 1.0,
                update: (dt, elapsed) => {
                    if (elapsed < 0.2) spike.position.y = -1 + (elapsed / 0.2) * (1.0 * level);
                },
                removeOnComplete: true
            });
        });

        const shakeDuration = 0.3 * level;
        const originalPos = this.scene.position.clone();
        this.effects.push({
            mesh: new THREE.Object3D(),
            startTime: this.clock.getElapsedTime(),
            duration: shakeDuration,
            update: (dt, elapsed) => {
                this.scene.position.x = originalPos.x + (Math.random() - 0.5) * 0.2 * level;
                this.scene.position.z = originalPos.z + (Math.random() - 0.5) * 0.2 * level;
            },
            removeOnComplete: false
        });
        setTimeout(() => { this.scene.position.copy(originalPos); }, shakeDuration * 1000);
    }

    public castPsyBeam(jelly: Jelly, target: Target, level: number) {
        const duration = 2.0;
        const tickRate = 0.1;
        let tickTimer = 0;

        const totalDamage = 50 * level * (1 + level * 0.3);
        const damagePerTick = totalDamage * (tickRate / duration);

        this.audioManager.play('magic_cast', 1.5);

        const group = new THREE.Group();
        this.scene.add(group);

        // Fix: Thinner beam for elegance
        const beamGeo = new THREE.CylinderGeometry(0.05 * level, 0.05 * level, 1, 8);
        beamGeo.rotateX(-Math.PI / 2);
        const beamMat = new THREE.MeshBasicMaterial({ color: level >= 3 ? 0xFFFFFF : 0x8e24aa, transparent: true, opacity: 0.6 });
        const beam = new THREE.Mesh(beamGeo, beamMat);
        group.add(beam);

        // Spectacular Detail: Spiral coil for Lvl 3+ (DESKTOP ONLY for performance)
        let coil: THREE.Mesh | null = null;
        if (level >= 3 && !isMobile()) {
            // We'll simulate a coil by scaling a separate cylinder or just a larger outer glow
            // A simple outer glow cylinder
            const coilGeo = new THREE.CylinderGeometry(0.2, 0.2, 1, 8, 1, true);
            coilGeo.rotateX(-Math.PI / 2);
            const coilMat = new THREE.MeshBasicMaterial({ color: 0xBA68C8, transparent: true, opacity: 0.3, side: THREE.DoubleSide });
            coil = new THREE.Mesh(coilGeo, coilMat);
            group.add(coil);
        }

        this.effects.push({
            mesh: group,
            startTime: this.clock.getElapsedTime(),
            duration: duration,
            update: (dt, elapsed) => {
                if (!target || target.hp <= 0 || target.isDying || jelly.hp <= 0) { group.visible = false; return; }

                const start = jelly.mesh.position.clone().add(new THREE.Vector3(0, 0.5, 0));
                const end = target.mesh.position.clone().add(new THREE.Vector3(0, 0.5, 0));
                const dist = start.distanceTo(end);

                group.position.copy(start);
                group.lookAt(end);

                // Scale beam Z to match distance
                beam.scale.z = dist;
                beam.position.z = dist / 2; // Cylinder center correction in local space after lookAt

                const pulse = 1 + Math.sin(elapsed * 20) * 0.5;
                beam.scale.x = pulse;
                beam.scale.y = pulse;

                if (coil) {
                    coil.scale.z = dist;
                    coil.position.z = dist / 2;
                    coil.rotation.z += dt * 10; // Spin effect
                }

                tickTimer += dt;
                if (tickTimer >= tickRate) {
                    tickTimer -= tickRate;
                    this.dealDamageToTarget(target, damagePerTick, ElementalType.Psychic);
                    this.spawnHitParticles(end, 0xab47bc);
                }

                // Level 3 trail particles (DESKTOP ONLY for performance)
                if (level >= 3 && !isMobile() && Math.random() > 0.7) {
                    const rDist = Math.random() * dist;
                    // Calculate world position along the beam
                    const particlePos = start.clone().lerp(end, rDist / dist);
                    this.spawnHitParticles(particlePos, 0xFFFFFF);
                }
            },
            removeOnComplete: true
        });
    }

    /**
     * Client-side attack prediction - show wind-up animation when monster enters attack range
     * This makes combat feel instant without waiting for server round-trip
     */
    private updateMonsterAttackPrediction(target: Target, entityId: string, deltaTime: number) {
        const userData = target.mesh.userData;
        const targetId = userData.targetId;
        
        if (!targetId) {
            // Monster has no target - clear any wind-up state
            userData.isPredictingAttack = false;
            return;
        }
        
        // Check if monster is targeting one of our jellies
        const parts = targetId.split('_jelly_');
        if (parts.length !== 2) return;
        
        const targetOwnerId = parts[0];
        const myId = Network.getInstance().socket.id;
        if (targetOwnerId !== myId) return;
        
        // Find the targeted jelly
        const jellyIndex = parseInt(parts[1]);
        const targetJelly = this.jellies[jellyIndex];
        if (!targetJelly || targetJelly.hp <= 0) {
            userData.isPredictingAttack = false;
            return;
        }
        
        // Calculate distance to target
        const dx = targetJelly.mesh.position.x - target.mesh.position.x;
        const dz = targetJelly.mesh.position.z - target.mesh.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        
        // Get monster's attack range (estimate based on type)
        const attackRange = this.getMonsterAttackRange(target.subType as MonsterTier);
        
        if (dist <= attackRange * 1.2) { // Predict slightly early for smoother feel
            if (!userData.isPredictingAttack) {
                // Start wind-up prediction
                userData.isPredictingAttack = true;
                userData.windupStartTime = this.clock.getElapsedTime();
                
                // Play visual wind-up effect
                this.playMonsterWindupEffect(target);
            }
            
            // Visual wind-up animation (lunge forward slightly)
            const windupTime = this.clock.getElapsedTime() - (userData.windupStartTime || 0);
            const windupProgress = Math.min(windupTime / 0.5, 1); // 0.5s wind-up
            
            // Lurch animation
            if (target.mesh.children[0]) {
                const lurchAmount = Math.sin(windupProgress * Math.PI) * 0.3;
                target.mesh.children[0].position.z = lurchAmount;
            }
        } else {
            // Out of range - cancel wind-up
            if (userData.isPredictingAttack) {
                userData.isPredictingAttack = false;
                // Reset visual position
                if (target.mesh.children[0]) {
                    target.mesh.children[0].position.z = 0;
                }
            }
        }
    }
    
    private getMonsterAttackRange(tier: MonsterTier): number {
        switch (tier) {
            case MonsterTier.Tier4_Archer: return 12;
            case MonsterTier.Tier4_Mage: return 10;
            case MonsterTier.Boss_Golem: return 3.5;
            case MonsterTier.Boss_Dragon: return 5;
            default: return 2.5;
        }
    }
    
    private playMonsterWindupEffect(target: Target) {
        // Create brief visual warning
        const flash = new THREE.Mesh(
            new THREE.RingGeometry(0.3, 0.5, 8),
            new THREE.MeshBasicMaterial({ 
                color: 0xff4444, 
                transparent: true, 
                opacity: 0.6,
                side: THREE.DoubleSide 
            })
        );
        flash.rotation.x = -Math.PI / 2;
        flash.position.copy(target.mesh.position);
        flash.position.y = 0.1;
        this.scene.add(flash);
        
        this.effects.push({
            mesh: flash,
            startTime: this.clock.getElapsedTime(),
            duration: 0.3,
            removeOnComplete: true,
            update: (dt, elapsed) => {
                const scale = 1 + elapsed * 2;
                flash.scale.setScalar(scale);
                (flash.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - elapsed / 0.3);
            }
        });
    }

    /**
     * LOD (Level of Detail) and Distance Culling System
     * This is a key rendering optimization used in professional games:
     * 
     * 1. DISTANCE CULLING: Objects beyond a certain distance are hidden entirely
     *    - Saves GPU from rendering things player can't meaningfully see
     *    - The fog already obscures distant objects, so hiding them is fine
     * 
     * 2. LOD (Level of Detail): Objects at different distances use different detail levels
     *    - Close objects: Full detail (all mesh children visible)
     *    - Medium distance: Reduced detail (hide small parts like eyes)
     *    - Far distance: Minimal detail (show only main body)
     * 
     * 3. FRUSTUM CULLING: Three.js handles this automatically - objects outside
     *    the camera view aren't rendered
     */
    private updateLODAndCulling() {
        // Get camera position for distance calculations
        const cameraPos = this.camera.position;
        
        // Calculate focal point (where player is looking - center of their jellies)
        const focalPoint = new THREE.Vector3();
        const livingJellies = this.jellies.filter(j => j.hp > 0);
        if (livingJellies.length > 0) {
            livingJellies.forEach(j => focalPoint.add(j.mesh.position));
            focalPoint.divideScalar(livingJellies.length);
        }
        
        // Process all targets (monsters and resources)
        for (const target of this.targets) {
            if (!target.mesh) continue;
            
            // Calculate distance from focal point (player's jellies), not camera
            // This ensures nearby gameplay-relevant objects stay detailed
            const distanceToPlayer = target.mesh.position.distanceTo(focalPoint);
            
            // Distance culling - hide objects too far away
            if (distanceToPlayer > this.CULLING_DISTANCE) {
                target.mesh.visible = false;
                continue;
            }
            
            // Make sure object is visible if within range
            target.mesh.visible = true;
            
            // Apply LOD based on distance
            this.applyLOD(target.mesh, distanceToPlayer);
        }
        
        // Also apply LOD to remote jellies in multiplayer
        this.remoteJellies.forEach((mesh, id) => {
            const distance = mesh.position.distanceTo(focalPoint);
            if (distance > this.CULLING_DISTANCE) {
                mesh.visible = false;
            } else {
                mesh.visible = true;
                this.applyLOD(mesh, distance);
            }
        });
    }
    
    /**
     * Apply Level of Detail to a mesh group based on distance
     * - HIGH: All children visible (close up, full detail)
     * - MED: Hide small decorative children (eyes, small parts)
     * - LOW: Only show the main body mesh
     */
    private applyLOD(mesh: THREE.Object3D, distance: number) {
        // Get the visual mesh (first child of the container group)
        const visualGroup = mesh.children[0];
        if (!visualGroup) return;
        
        if (distance <= this.LOD_DISTANCE_HIGH) {
            // HIGH LOD - show everything
            visualGroup.traverse(child => {
                if (child instanceof THREE.Mesh && !child.userData.isHitbox) {
                    child.visible = true;
                }
            });
        } else if (distance <= this.LOD_DISTANCE_MED) {
            // MEDIUM LOD - hide small details (eyes, decorations)
            let isFirst = true;
            visualGroup.traverse(child => {
                if (child instanceof THREE.Mesh && !child.userData.isHitbox) {
                    // Keep the first (main body) mesh, hide smaller ones
                    if (isFirst) {
                        child.visible = true;
                        isFirst = false;
                    } else {
                        // Hide meshes that are small (likely eyes, details)
                        const box = new THREE.Box3().setFromObject(child);
                        const size = box.getSize(new THREE.Vector3());
                        const volume = size.x * size.y * size.z;
                        child.visible = volume > 0.1; // Hide small decorative parts
                    }
                }
            });
        } else {
            // LOW LOD - only show main body
            let isFirst = true;
            visualGroup.traverse(child => {
                if (child instanceof THREE.Mesh && !child.userData.isHitbox) {
                    child.visible = isFirst;
                    isFirst = false;
                }
            });
        }
    }

    private updateEffects(deltaTime: number) {
        const now = this.clock.getElapsedTime();
        this.updateZoneSpawns(deltaTime);

        // Constant low-cost update for target frame logic (data correctness)
        if (this.selectedTarget) {
            if (this.selectedTarget.hp <= 0 || this.selectedTarget.isDying) {
                this.selectedTarget = null;
                this.callbacks.onTargetInfoUpdate(null);
            } else if (this.frameCount % this.UI_UPDATE_INTERVAL === 0) {
                this.callbacks.onTargetInfoUpdate(this.selectedTarget);
            }
        }

        for (let i = this.effects.length - 1; i >= 0; i--) {
            const effect = this.effects[i];
            const elapsedTime = now - effect.startTime;
            if (elapsedTime > effect.duration) {
                if (effect.removeOnComplete !== false) {
                    effect.mesh.visible = false;
                    this.disposeObject(effect.mesh);
                }
                this.effects.splice(i, 1);
                continue;
            }
            // In low FPS mode, skip updating some effects (every other frame)
            // This reduces CPU work while keeping essential gameplay visible
            if (this.lowFpsMode && this.frameCount % 2 === 0 && i % 2 === 1) {
                continue; // Skip this effect's update this frame
            }
            effect.update(deltaTime, elapsedTime);
        }

        const firstSelected = this.selectedJellies[0];
        const currentTarget = firstSelected ? firstSelected.getTarget() : null;
        if (currentTarget && currentTarget.hp > 0 && !currentTarget.isDying) {
            this.targetIndicator.visible = true;
            this.targetIndicator.position.copy(currentTarget.mesh.position);
            this.targetIndicator.position.y = 0.2;
            const scale = 1 + Math.sin(now * 8) * 0.1;
            this.targetIndicator.scale.set(scale, scale, scale);
        } else {
            this.targetIndicator.visible = false;
        }

        this.selectionIndicators.forEach(indicator => indicator.visible = false);
        this.selectedJellies.forEach((jelly, index) => {
            if (index < this.selectionIndicators.length) {
                const indicator = this.selectionIndicators[index];
                indicator.visible = true;
                indicator.position.copy(jelly.mesh.position);
                indicator.position.y = 0.1;
                indicator.rotation.z = now;
            }
        });
    }

    private animate = () => {
        const frameStart = performance.now();
        
        this.animationFrameId = requestAnimationFrame(this.animate);
        const deltaTime = this.clock.getDelta();
        const currentTime = Date.now();
        this.frameCount++;

        // Performance: Track FPS using rolling average
        if (this.perfDebugEnabled) {
            this.perfFrameTimes.push(deltaTime);
            if (this.perfFrameTimes.length > 60) this.perfFrameTimes.shift();
            const avgDt = this.perfFrameTimes.reduce((a, b) => a + b, 0) / this.perfFrameTimes.length;
            this.perfStats.fps = 1 / avgDt;
            this.perfStats.entityCount = this.worldEntityTargets.size;
            this.perfStats.effectCount = this.effects.length;
            this.perfStats.remoteJellyCount = this.remoteJellies.size;
            
            // Dynamic Quality Scaling: Enable/disable low FPS mode based on performance
            if (this.frameCount % this.fpsCheckInterval === 0) {
                if (!this.lowFpsMode && this.perfStats.fps < this.LOW_FPS_THRESHOLD) {
                    this.lowFpsMode = true;
                    console.log('[Performance] Low FPS detected, enabling quality reduction');
                } else if (this.lowFpsMode && this.perfStats.fps > this.HIGH_FPS_THRESHOLD) {
                    this.lowFpsMode = false;
                    console.log('[Performance] FPS recovered, restoring quality');
                }
            }
        }

        let interpStart = 0, interpEnd = 0;
        if (this.isMultiplayer) {
            interpStart = performance.now();
            // ================================================================
            // INSTANT SNAP SYSTEM (LoL-style snappy movement)
            // Entities snap to server position instantly - no lerp
            // This makes movement feel identical to local controlled chars
            // ================================================================
            
            // Remote jellies (other players) - INSTANT SNAP
            this.remoteJellies.forEach((mesh, jellyId) => {
                // Position: snap instantly to target (like local chars)
                if (mesh.userData.targetX !== undefined && mesh.userData.targetZ !== undefined) {
                    mesh.position.x = mesh.userData.targetX;
                    mesh.position.z = mesh.userData.targetZ;
                }
                
                // Rotation: snap instantly (no lerp - same as local chars)
                if (mesh.userData.targetRotY !== undefined) {
                    mesh.rotation.y = mesh.userData.targetRotY;
                }
                
                // Simple bobbing for life-like movement
                mesh.position.y = 0.5 + Math.sin(this.clock.elapsedTime * 2 + mesh.id) * 0.05;
                
                // Check for stale data (no updates in 3+ seconds)
                const lastUpdate = mesh.userData.lastUpdateTime || 0;
                const timeSinceUpdate = Date.now() - lastUpdate;
                if (lastUpdate > 0 && timeSinceUpdate > 3000) {
                    // Visual feedback: make mesh semi-transparent when stale
                    mesh.traverse(child => {
                        if (child instanceof THREE.Mesh && child.material) {
                            const mat = child.material as THREE.MeshStandardMaterial;
                            mat.transparent = true;
                            mat.opacity = 0.4;
                        }
                    });
                } else if (lastUpdate > 0) {
                    // Restore opacity when receiving updates
                    mesh.traverse(child => {
                        if (child instanceof THREE.Mesh && child.material) {
                            const mat = child.material as THREE.MeshStandardMaterial;
                            if (mat.opacity < 0.9) {
                                mat.opacity = Math.min(1, mat.opacity + deltaTime * 2);
                                if (mat.opacity >= 0.9) mat.transparent = false;
                            }
                        }
                    });
                }
            });

            // World entities (monsters) - INSTANT SNAP (same as local chars)
            this.worldEntityTargets.forEach((target, entityId) => {
                if (target.mesh.userData.entityKind !== 'monster') return;
                if (!target.mesh.visible) return;
                
                // Get interpolated position from buffer
                const interpResult = this.interpolationBuffer.getInterpolatedPosition(entityId, currentTime, deltaTime);
                
                if (interpResult) {
                    // INSTANT SNAP to position (no lerp - same as local chars)
                    target.mesh.position.x = interpResult.x;
                    target.mesh.position.z = interpResult.z;
                    
                    // Face movement direction INSTANTLY (same as local chars)
                    // Eyes are on +Z face, so add PI to atan2 result
                    if (interpResult.velocityX !== 0 || interpResult.velocityZ !== 0) {
                        target.mesh.rotation.y = Math.atan2(interpResult.velocityX, interpResult.velocityZ) + Math.PI;
                    }
                    
                    // Visual feedback for stale/laggy entities
                    if (interpResult.isStale) {
                        // Fade out slightly to indicate connection issue
                        target.mesh.traverse(child => {
                            if (child instanceof THREE.Mesh && child.material) {
                                const mat = child.material as THREE.MeshStandardMaterial;
                                if (mat.opacity !== undefined) {
                                    mat.transparent = true;
                                    mat.opacity = 0.5;
                                }
                            }
                        });
                    } else {
                        // Restore full opacity
                        target.mesh.traverse(child => {
                            if (child instanceof THREE.Mesh && child.material) {
                                const mat = child.material as THREE.MeshStandardMaterial;
                                if (mat.opacity !== undefined && mat.opacity < 1) {
                                    mat.opacity = Math.min(1, mat.opacity + deltaTime * 2);
                                    if (mat.opacity >= 1) mat.transparent = false;
                                }
                            }
                        });
                    }
                }
                
                // Client-side attack prediction
                this.updateMonsterAttackPrediction(target, entityId, deltaTime);
            });
            
            interpEnd = performance.now();
            this.perfStats.interpolationTime = interpEnd - interpStart;
        }

        const jellyStart = performance.now();
        this.jellies.forEach(jelly => jelly.update(deltaTime));
        this.perfStats.jellyUpdateTime = performance.now() - jellyStart;

        // LOD and Distance Culling - major performance optimization
        // Only update every N frames to reduce overhead
        this.lodUpdateCounter++;
        if (this.lodUpdateCounter >= this.LOD_UPDATE_INTERVAL) {
            this.lodUpdateCounter = 0;
            this.updateLODAndCulling();
        }

        // Raycasting & Hover logic is somewhat expensive, but needed for input.
        // Optimization: Skip hover check - more aggressively in low FPS mode
        const hoverInterval = this.lowFpsMode ? 4 : 2;
        if (this.frameCount % hoverInterval === 0) {
            this.updateHover();
        }

        this.updateTargetsOnScreen();

        // Single-player OR multiplayer host runs monster logic
        if (!this.isMultiplayer) {
            this.updateEnemyAI(deltaTime);
            this.updateZoneSpawns(deltaTime);
        }

        const effectsStart = performance.now();
        this.updateEffects(deltaTime);
        this.perfStats.effectsTime = performance.now() - effectsStart;

        const cameraTargetPosition = new THREE.Vector3();
        const livingJellies = this.jellies.filter(j => j.hp > 0);

        if (this.selectedJellies.length > 0) {
            this.selectedJellies.forEach(j => cameraTargetPosition.add(j.mesh.position));
            cameraTargetPosition.divideScalar(this.selectedJellies.length);
        } else if (livingJellies.length > 0) {
            livingJellies.forEach(j => cameraTargetPosition.add(j.mesh.position));
            cameraTargetPosition.divideScalar(livingJellies.length);
        }

        const idealOffset = new THREE.Vector3(-35, 45, 35);
        const targetWithOffset = cameraTargetPosition.clone().add(idealOffset);
        this.camera.position.lerp(targetWithOffset, 0.05);

        // Multiplayer Updates
        let networkStart = 0;
        if (this.isMultiplayer) {
            networkStart = performance.now();
            // Throttle network updates to 20Hz for bandwidth efficiency
            // Client-side interpolation handles smoothness between updates
            this.networkUpdateAccumulator += deltaTime;
            
            if (this.networkUpdateAccumulator >= this.NETWORK_UPDATE_RATE) {
                this.networkUpdateAccumulator = 0;
                
                this.jellies.forEach((jelly, index) => {
                    const id = `${Network.getInstance().socket.id}_jelly_${index}`;
                    this.jellyNetworkMap.set(id, jelly);
                    Network.getInstance().sendPlayerUpdate({
                        id: id,
                        x: jelly.mesh.position.x,
                        z: jelly.mesh.position.z,
                        rotationY: jelly.mesh.rotation.y,
                        hp: jelly.hp,
                        maxHp: jelly.maxHp,
                        isDead: jelly.hp <= 0,
                        state: jelly.state
                    });
                });
            }
            
            this.perfStats.networkTime = performance.now() - networkStart;
        }

        // Update minimap (throttle in low FPS mode)
        if (!this.lowFpsMode || this.frameCount % 3 === 0) {
            this.updateMinimap();
        }

        const renderStart = performance.now();
        this.renderer.render(this.scene, this.camera);
        this.perfStats.renderTime = performance.now() - renderStart;
        
        // Update performance overlay
        this.perfStats.frameTime = performance.now() - frameStart;
        if (this.perfDebugEnabled && this.frameCount % 10 === 0) {
            this.updatePerfOverlay();
        }
    }

    public dispose() {
        cancelAnimationFrame(this.animationFrameId);
        this.canvas.removeEventListener('pointerdown', this.onPointerDown);
        this.canvas.removeEventListener('pointermove', this.onPointerMove);
        this.canvas.removeEventListener('pointerup', this.onPointerUp);
        this.canvas.removeEventListener('pointercancel', this.onPointerUp);
        window.removeEventListener('resize', this.onWindowResize);
        window.removeEventListener('keydown', this.onKeyDown);
        this.renderer.dispose();
        this.worldEntityTargets.clear();
        this.jellyNetworkMap.clear();
        
        // Clean up interpolation buffer
        this.interpolationBuffer.clear();
        
        // Clean up attack warning indicators
        this.attackWarningIndicators.forEach(indicator => {
            this.scene.remove(indicator);
            indicator.geometry.dispose();
            (indicator.material as THREE.Material).dispose();
        });
        this.attackWarningIndicators.clear();
    }
}
