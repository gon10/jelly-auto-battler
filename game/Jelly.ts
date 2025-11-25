
import * as THREE from 'three';
import { Target, JellyState, TargetType, JellyRole, CharacterConfig, ElementalType } from './types';
import { Game } from './Game';

export class Jelly {
    public mesh: THREE.Group;
    private body: THREE.Mesh;
    public state: JellyState = JellyState.Idle;
    private target: Target | null = null;
    private moveTargetPosition: THREE.Vector3 | null = null;

    public id: number;
    public role: JellyRole;
    public type: ElementalType;
    public level: number = 1;
    public abilityLevel: number = 1;
    public abilityProgress: number = 0;

    public hp: number;
    public maxHp: number;
    public mana: number;
    public maxMana: number;

    private baseMaxHp: number;
    private baseDamage: number;

    private manaPerHit: number;
    private speed: number;
    private interactionRange: number;
    private interactionTimer = 0;
    private attackSpeed: number;
    private damage: number;
    public isSelected = false;

    private game: Game;

    private initialY: number;
    private idleTime = 0;
    private moveTime = 0;

    private sword: THREE.Group;
    private pickaxe: THREE.Group;
    private toolPivot: THREE.Group;

    private isActionAnimationPlaying = false;
    private actionAnimationTime = 0;
    private readonly actionAnimationDuration = 0.5;
    private readonly hitFrameTime = 0.25;
    private hasDealtDamageThisAction = false;

    private castTime = 0;
    private castDuration = 1.0;

    private stepTimer = 0;
    private readonly stepInterval = 0.35;

    private originalColor: number;
    private regenTimer = 0;
    private readonly regenInterval = 1.0;

    // Optimizations
    private hitFlashTimer = 0;
    private static _tempVec = new THREE.Vector3(); // Reusable vector to reduce GC
    private static _lookAtPos = new THREE.Vector3();

    constructor(game: Game, id: number, config: CharacterConfig) {
        this.game = game;
        this.id = id;
        this.role = config.role;
        this.type = config.type;
        this.mana = 0;
        this.manaPerHit = 12;

        this.mesh = Jelly.createMesh(config);
        this.body = this.mesh.children[0] as THREE.Mesh;
        this.toolPivot = this.body.children.find(c => c.type === 'Group') as THREE.Group;
        this.sword = this.toolPivot.children[0] as THREE.Group;
        this.pickaxe = this.toolPivot.children[1] as THREE.Group;

        this.baseMaxHp = config.baseHp;
        this.baseDamage = config.baseDamage;
        this.maxMana = config.baseMana;

        this.calculateStats();
        this.hp = this.maxHp;

        switch (this.role) {
            case JellyRole.Warrior:
                this.speed = 10;
                this.interactionRange = 2.5;
                this.attackSpeed = 0.8;
                this.castDuration = 0;
                break;
            case JellyRole.Tank:
                this.speed = 8;
                this.interactionRange = 2.5;
                this.attackSpeed = 1.2;
                this.castDuration = 0.8;
                break;
            case JellyRole.Mage:
                this.speed = 9;
                this.interactionRange = 8.0;
                this.attackSpeed = 1.0;
                this.castDuration = 1.5;
                break;
        }

        if (this.type === ElementalType.Electric) {
            this.speed *= 1.3;
            this.attackSpeed *= 0.7;
        }

        this.originalColor = config.color;
        this.initialY = this.mesh.position.y;

        // Add hitbox userData for raycasting
        this.body.userData.parentJelly = this;
    }

    public static createMesh(config: CharacterConfig): THREE.Group {
        const mesh = new THREE.Group();

        const bodyGeometry = new THREE.BoxGeometry(0.8, 0.8, 0.8);
        const bodyMaterial = new THREE.MeshStandardMaterial({
            color: config.color,
            metalness: 0.1,
            roughness: 0.2,
            transparent: true,
            opacity: 0.9,
            emissive: config.color,
            emissiveIntensity: 0.2
        });
        const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
        body.castShadow = true;
        body.receiveShadow = true;

        // Eyes
        const eyeGeometry = new THREE.BoxGeometry(0.15, 0.15, 0.05);
        const eyeMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const leftEye = new THREE.Mesh(eyeGeometry, eyeMaterial);
        leftEye.position.set(-0.2, 0.1, 0.41);
        const rightEye = new THREE.Mesh(eyeGeometry, eyeMaterial);
        rightEye.position.set(0.2, 0.1, 0.41);

        const pupilGeometry = new THREE.BoxGeometry(0.05, 0.05, 0.06);
        const pupilMaterial = new THREE.MeshBasicMaterial({ color: 0x000000 });
        const leftPupil = new THREE.Mesh(pupilGeometry, pupilMaterial);
        leftPupil.position.set(0, 0, 0.02);
        const rightPupil = new THREE.Mesh(pupilGeometry, pupilMaterial);
        rightPupil.position.set(0, 0, 0.02);

        leftEye.add(leftPupil);
        rightEye.add(rightPupil);

        body.add(leftEye);
        body.add(rightEye);

        const toolPivot = new THREE.Group();
        toolPivot.position.set(0, 0.2, 0);
        body.add(toolPivot);

        // Voxel Sword
        const swordHandle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.05), new THREE.MeshStandardMaterial({ color: 0x666666 }));
        const swordBlade = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.8, 0.05), new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.8, roughness: 0.2 }));
        swordBlade.position.y = 0.55;
        const swordCrossguard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.05), new THREE.MeshStandardMaterial({ color: 0x666666 }));
        swordCrossguard.position.y = 0.15;

        const sword = new THREE.Group();
        sword.add(swordHandle, swordBlade, swordCrossguard);
        sword.rotation.z = -Math.PI / 4;
        sword.rotation.y = Math.PI / 2;
        sword.position.set(0.6, 0, 0.2);
        sword.visible = false;
        toolPivot.add(sword);

        // Voxel Pickaxe
        const pickaxe = new THREE.Group();
        const pickaxeHandle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.8, 0.05), new THREE.MeshStandardMaterial({ color: 0x8d6e63 }));
        const pickaxeHead = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.1), new THREE.MeshStandardMaterial({ color: 0x7f8c8d }));
        pickaxeHead.position.y = 0.4;
        pickaxeHead.geometry.translate(0, -0.05, 0);

        pickaxe.add(pickaxeHandle, pickaxeHead);
        pickaxe.position.set(0.6, 0, 0.2);
        pickaxe.rotation.z = -Math.PI / 4;
        pickaxe.rotation.y = Math.PI / 2;
        pickaxe.visible = false;
        toolPivot.add(pickaxe);

        mesh.add(body);
        mesh.position.y = 0.5;

        return mesh;
    }

    public calculateStats() {
        const levelMod = this.level - 1;
        this.maxHp = Math.floor(this.baseMaxHp * (1 + 0.15 * levelMod));
        this.damage = Math.floor(this.baseDamage * (1 + 0.10 * levelMod));
    }

    public setLevel(newLevel: number) {
        if (newLevel <= this.level) return;
        this.level = newLevel;
        const oldMaxHp = this.maxHp;
        this.calculateStats();
        this.hp += (this.maxHp - oldMaxHp);
        this.game.spawnLevelUpEffect(this.mesh);
        this.game.callbacks.onJellyLevelChange(this.id, this.level, this.abilityLevel, this.abilityProgress);
        this.game.callbacks.onJellyHpChange(this.id, this.hp, this.maxHp);
    }

    public tryUpgradeAbility(talismanType: ElementalType): boolean {
        if (talismanType !== this.type) return false;
        if (this.abilityLevel >= 3) return false;

        this.abilityProgress++;

        if (this.abilityProgress >= 3) {
            this.abilityProgress = 0;
            this.abilityLevel++;
            this.game.audioManager.play('level_up', 0.5);
            this.game.spawnLevelUpEffect(this.mesh);
        } else {
            this.game.audioManager.play('magic_cast', 1.5);
        }

        this.game.callbacks.onJellyLevelChange(this.id, this.level, this.abilityLevel, this.abilityProgress);
        return true;
    }

    public moveTo(point: THREE.Vector3) {
        if (this.hp <= 0 || this.state === JellyState.Casting) return;
        this.state = JellyState.MovingToPoint;
        this.moveTargetPosition = point.clone();
        this.moveTargetPosition.y = this.initialY;
        this.target = null;
        this.hideTools();
        // Stop any current attack animation to prevent visual glitches and stuck states
        this.isActionAnimationPlaying = false;
    }

    public setInteractionTarget(target: Target) {
        if (this.hp <= 0 || this.state === JellyState.Casting) return;

        if (this.target?.id === target.id && (this.state === JellyState.Fighting || this.state === JellyState.Farming)) {
            return;
        }

        this.state = JellyState.MovingToTarget;
        this.target = target;
        this.moveTargetPosition = null;
        this.hideTools();
        // Stop any current attack animation
        this.isActionAnimationPlaying = false;
    }

    public getTarget(): Target | null {
        return this.target;
    }

    public clearTargetAndGoIdle() {
        this.target = null;
        if (this.state !== JellyState.Casting) {
            this.state = JellyState.Idle;
            this.isActionAnimationPlaying = false;
            this.hideTools();
        }
    }

    private hideTools() {
        this.sword.visible = false;
        this.pickaxe.visible = false;
    }

    public takeDamage(amount: number) {
        this.hp -= amount;
        this.game.audioManager.play('player_hurt');
        this.game.callbacks.onJellyHpChange(this.id, this.hp, this.maxHp);

        // FIX: Use timer-based flashing instead of setTimeout to avoid race conditions/permanent color change
        this.hitFlashTimer = 0.15;
        (this.body.material as THREE.MeshStandardMaterial).color.setHex(0xff0000);

        if (this.hp <= 0) {
            this.hp = 0;
            this.state = JellyState.Idle;
            this.hideTools();
            this.hitFlashTimer = 0; // Stop flashing
            (this.body.material as THREE.MeshStandardMaterial).color.setHex(0x333333);
            this.body.scale.set(1, 0.2, 1);
        }
    }

    public revive() {
        this.hp = this.maxHp;
        this.mana = 0;
        this.state = JellyState.Idle;
        (this.body.material as THREE.MeshStandardMaterial).color.setHex(this.originalColor);
        this.body.scale.set(1, 1, 1);
        this.mesh.position.y = this.initialY;

        this.game.callbacks.onJellyHpChange(this.id, this.hp, this.maxHp);
        this.game.callbacks.onJellyManaChange(this.id, this.mana, this.maxMana);
        this.game.spawnHealEffect(this.mesh);
        this.game.audioManager.play('level_up');
    }

    private animateIdle(deltaTime: number) {
        this.idleTime += deltaTime * 2;
        this.mesh.position.y = this.initialY + Math.sin(this.idleTime) * 0.1;
        this.body.scale.y = 1 + Math.sin(this.idleTime) * 0.05;
        this.body.scale.x = 1 - Math.sin(this.idleTime) * 0.05;
        this.body.scale.z = 1 - Math.sin(this.idleTime) * 0.05;
        this.toolPivot.rotation.set(0, 0, 0);
    }

    private animateMove(deltaTime: number) {
        this.moveTime += deltaTime * 15;
        this.mesh.position.y = this.initialY + Math.abs(Math.sin(this.moveTime)) * 0.3;
        this.toolPivot.rotation.set(0, 0, 0);

        this.stepTimer += deltaTime;
        if (this.stepTimer >= this.stepInterval) {
            this.stepTimer = 0;
            this.game.audioManager.play('footstep');
        }
    }

    private gainMana() {
        if (this.mana >= this.maxMana) return;
        this.mana = Math.min(this.maxMana, this.mana + this.manaPerHit);
        this.game.callbacks.onJellyManaChange(this.id, this.mana, this.maxMana);
    }

    private handleHit() {
        if (!this.target) return;
        this.gainMana();

        const isVulnerable = this.target.debuffs?.some(d => d.type === 'vulnerable');
        this.game.dealDamageToTarget(this.target, this.damage * (isVulnerable ? 1.5 : 1.0), this.type);
    }

    private castAbility(): boolean {
        let castSuccess = false;
        let abilityType = '';
        let targetPos: THREE.Vector3 | undefined;

        switch (this.type) {
            case ElementalType.Fire:
                if (this.target) {
                    targetPos = this.target.mesh.position.clone();
                    this.game.castMeteor(targetPos, this.abilityLevel);
                    abilityType = 'meteor';
                    castSuccess = true;
                }
                break;
            case ElementalType.Water:
                this.game.castTsunami(this.mesh.position, this.abilityLevel);
                abilityType = 'tsunami';
                targetPos = this.mesh.position.clone();
                castSuccess = true;
                break;
            case ElementalType.Grass:
                this.game.castRazorLeaf(this, this.abilityLevel);
                abilityType = 'razorleaf';
                castSuccess = true;
                break;
            case ElementalType.Electric:
                this.game.castLightningUltimate(this, this.abilityLevel);
                abilityType = 'lightning';
                castSuccess = true;
                break;
            case ElementalType.Rock:
                this.game.castEarthShatter(this.mesh.position, this.abilityLevel);
                abilityType = 'earthshatter';
                targetPos = this.mesh.position.clone();
                castSuccess = true;
                break;
            case ElementalType.Psychic:
                if (this.target) {
                    this.game.castPsyBeam(this, this.target, this.abilityLevel);
                    abilityType = 'psybeam';
                    targetPos = this.target.mesh.position.clone();
                    castSuccess = true;
                }
                break;
        }

        if (castSuccess) {
            this.mana = 0;
            this.game.callbacks.onJellyManaChange(this.id, this.mana, this.maxMana);

            // Broadcast ability animation to other players
            this.game.broadcastAbilityAnimation(this.id, abilityType, targetPos);
        }
        return castSuccess;
    }

    private updateActionAnimation(deltaTime: number) {
        this.actionAnimationTime += deltaTime;
        const progress = Math.min(this.actionAnimationTime / this.actionAnimationDuration, 1);
        const swingAngle = Math.sin(progress * Math.PI);

        if (this.state === JellyState.Fighting) {
            this.toolPivot.rotation.x = -swingAngle * 2;
            this.body.rotation.y += swingAngle * 0.2;
        } else if (this.state === JellyState.Farming) {
            this.toolPivot.rotation.x = -swingAngle * 1.5;
        }

        if (this.actionAnimationTime >= this.hitFrameTime && !this.hasDealtDamageThisAction) {
            this.hasDealtDamageThisAction = true;
            this.game.audioManager.play('sword_swing');
            this.handleHit();
        }

        if (this.actionAnimationTime >= this.actionAnimationDuration) {
            this.isActionAnimationPlaying = false;
            this.actionAnimationTime = 0;
            this.toolPivot.rotation.set(0, 0, 0);
            this.body.rotation.set(0, 0, 0);
        }
    }

    private handleMovement(targetPosition: THREE.Vector3, deltaTime: number): boolean {
        const distance = this.mesh.position.distanceTo(targetPosition);
        const range = this.target ? this.interactionRange : 0.5;

        if (distance <= range) {
            return true;
        }

        this.animateMove(deltaTime);

        // Optimization: Use temp vector
        Jelly._tempVec.copy(targetPosition).sub(this.mesh.position).normalize().multiplyScalar(this.speed * deltaTime);
        this.mesh.position.add(Jelly._tempVec);

        // Face movement direction
        // Calculate angle directly - eyes are on +Z face, so use atan2(dx, dz) + PI
        const dx = targetPosition.x - this.mesh.position.x;
        const dz = targetPosition.z - this.mesh.position.z;
        this.mesh.rotation.y = Math.atan2(dx, dz) + Math.PI;
        return false;
    }

    update(deltaTime: number) {
        if (this.hp <= 0) {
            return;
        }

        // Handle Hit Flash Revert
        if (this.hitFlashTimer > 0) {
            this.hitFlashTimer -= deltaTime;
            if (this.hitFlashTimer <= 0) {
                (this.body.material as THREE.MeshStandardMaterial).color.setHex(this.originalColor);
            }
        }

        if (this.hp < this.maxHp) {
            this.regenTimer += deltaTime;
            if (this.regenTimer >= this.regenInterval) {
                this.regenTimer = 0;
                this.hp = Math.min(this.maxHp, this.hp + 2 + (this.level * 0.5));
                this.game.callbacks.onJellyHpChange(this.id, this.hp, this.maxHp);
            }
        }

        // UPDATE COOLDOWN GLOBALLY
        // This prevents "reset exploit" by clicking different targets
        if (this.interactionTimer > 0) {
            this.interactionTimer -= deltaTime;
        }

        if (this.mana >= this.maxMana && this.state !== JellyState.Casting) {
            const isInstantCast = this.role === JellyRole.Warrior;

            if (isInstantCast) {
                this.castAbility();
            } else {
                if (this.castAbility()) {
                    this.state = JellyState.Casting;
                    this.castTime = 0;
                    this.isActionAnimationPlaying = false;
                    this.hideTools();
                }
            }
        }

        switch (this.state) {
            case JellyState.Idle:
                this.animateIdle(deltaTime);
                this.hideTools();
                break;

            case JellyState.MovingToPoint:
                if (this.moveTargetPosition) {
                    if (this.handleMovement(this.moveTargetPosition, deltaTime)) {
                        this.state = JellyState.Idle;
                        this.moveTargetPosition = null;
                    }
                }
                break;

            case JellyState.MovingToTarget:
                if (this.target) {
                    if (this.target.hp <= 0 || this.target.isDying) {
                        this.clearTargetAndGoIdle();
                        return;
                    }
                    if (this.handleMovement(this.target.mesh.position, deltaTime)) {
                        this.state = this.target.type === TargetType.Monster ? JellyState.Fighting : JellyState.Farming;
                        // FIX: Do NOT reset interactionTimer here. This forces the unit to respect the cooldown
                        // even if they switch targets instantly.
                    }
                } else {
                    this.state = JellyState.Idle;
                }
                break;

            case JellyState.Farming:
            case JellyState.Fighting:
                if (!this.target || this.target.hp <= 0 || this.target.isDying) {
                    this.clearTargetAndGoIdle();
                    return;
                }

                this.pickaxe.visible = this.state === JellyState.Farming;
                this.sword.visible = this.state === JellyState.Fighting;

                // Face the target - eyes are on +Z, so add PI to lookAt result
                const dx = this.target.mesh.position.x - this.mesh.position.x;
                const dz = this.target.mesh.position.z - this.mesh.position.z;
                this.mesh.rotation.y = Math.atan2(dx, dz) + Math.PI;

                if (this.isActionAnimationPlaying) {
                    this.updateActionAnimation(deltaTime);
                }

                // Timer is now updated globally at top of function

                if (this.interactionTimer <= 0 && !this.isActionAnimationPlaying) {
                    this.isActionAnimationPlaying = true;
                    this.actionAnimationTime = 0;
                    this.hasDealtDamageThisAction = false;
                    this.interactionTimer = this.attackSpeed;

                    // Broadcast attack animation to other players
                    if (this.state === JellyState.Fighting) {
                        this.game.broadcastAttackAnimation(this.id);
                    }
                }
                break;

            case JellyState.Casting:
                this.castTime += deltaTime;
                const castProgress = this.castTime / this.castDuration;

                this.mesh.position.y = this.initialY + Math.sin(castProgress * Math.PI) * 0.5;
                this.mesh.rotation.y += deltaTime * 15;
                this.body.scale.setScalar(1 + Math.sin(castProgress * Math.PI) * 0.1);

                if (this.castTime >= this.castDuration) {
                    // Restore facing toward target instead of resetting to 0
                    if (this.target && this.target.hp > 0 && !this.target.isDying) {
                        // Face the target - eyes are on +Z, so add PI
                        const dx = this.target.mesh.position.x - this.mesh.position.x;
                        const dz = this.target.mesh.position.z - this.mesh.position.z;
                        this.mesh.rotation.y = Math.atan2(dx, dz) + Math.PI;
                    } else {
                        this.mesh.rotation.y = Math.PI; // Default facing (eyes toward +Z means rotation PI)
                    }
                    this.mesh.position.y = this.initialY;
                    this.body.scale.setScalar(1);

                    if (this.target && this.target.hp > 0 && !this.target.isDying) {
                        this.state = JellyState.MovingToTarget;
                    } else {
                        this.state = JellyState.Idle;
                    }
                }
                break;
        }
    }
}
