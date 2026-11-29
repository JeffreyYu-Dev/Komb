import Phaser from "phaser";

class Bomb {
    private power: number = 20; // Explosion radius
    private fuseTime: number = 3000; // Time before explosion (ms)
    private isActive: boolean = false;
    private sprite: Phaser.GameObjects.Arc | null = null;

    getPower() {
        return this.power;
    }

    getFuseTime() {
        return this.fuseTime;
    }

    getIsActive() {
        return this.isActive;
    }

    getSprite() {
        return this.sprite;
    }

    // Place bomb on the scene
    deploy(scene: Phaser.Scene, x: number, y: number) {
        if (this.isActive) {
            return;
        }
        this.sprite = scene.add.circle(x, y, 10, 0xffffff);
        this.isActive = true;
    }

    explode(scene: Phaser.Scene) {
        if (this.sprite == null || !this.isActive) {
            return null;
        }

        const explosion = scene.add.circle(this.sprite.x, this.sprite.y, this.power, 0xff0000);
        this.reset();
        scene.time.delayedCall(500, () => {
            explosion.destroy();
        })

        return Phaser.GameObjects.Arc;
    }

    // Reset bomb after exploded
    reset() {
        this.sprite?.destroy();
        this.sprite = null;
        this.isActive = false;
    }
}

export default Bomb;