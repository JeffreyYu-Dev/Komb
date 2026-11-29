import Phaser from 'phaser';
import Player from './entities/Player';
import Bomb from './entities/Bomb';

class GameScene extends Phaser.Scene {
    private player!: Player;
    private keys!: Record<string, Phaser.Input.Keyboard.Key>;
    private bombs!: Bomb;

    constructor() {
        super("GameScene");
    }

    create() {
        // Create a blue square at position (400, 300)
        this.player = new Player("1", this.add.rectangle(400, 300, 50, 25, 0x3498db));

        // Initialize bomb
        this.bombs = new Bomb();

        // Register WASAD keyboard controls
        this.keys = this.input.keyboard!.addKeys("W, A, S, D, SPACE") as Record<string, Phaser.Input.Keyboard.Key>;
    }

    update(time: number, delta: number) {
        const sprite = this.player.getSprite();
        const speed = this.player.getSpeed();
        const movement = speed * (delta / 1000);

        let x = 0;
        let y = 0;

        if (this.keys.W.isDown) y -= 1;
        if (this.keys.S.isDown) y += 1;
        if (this.keys.A.isDown) x -= 1;
        if (this.keys.D.isDown) x += 1;

        const direction = new Phaser.Math.Vector2(x,y);
        direction.normalize();

        sprite.x += direction.x * movement;
        sprite.y += direction.y * movement;
    
        // Prevent player from leaving the arena
        sprite.x = Phaser.Math.Clamp(sprite.x, 20, 780);
        sprite.y = Phaser.Math.Clamp(sprite.y, 20, 580);
    
        // Mouse aiming and player rotation
        const pointer = this.input.activePointer;
        const angle = Phaser.Math.Angle.Between(sprite.x, sprite.y, pointer.worldX, pointer.worldY);
        sprite.setRotation(angle);

        // Place bomb
        if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
            const bomb = this.player.getAvailableBomb();
            if (bomb != null) {
                bomb.deploy(this, sprite.x, sprite.y);
                this.time.delayedCall(bomb.getFuseTime(), () => {
                    bomb.explode(this);
                })
            }


            // const bomb = this.add.circle(sprite.x, sprite.y, 10, 0xffffff);
            // this.time.delayedCall(3000, () => {
            //     const explosion = this.add.circle(bomb.x, bomb.y, 20, 0xff0000);
            //     const explosion_distance = Phaser.Math.Distance.Between(sprite.x, sprite.y, explosion.x, explosion.y);
            //     if (explosion_distance <= explosion.radius) {
            //         console.log("Player hit!");
            //     }
            //     bomb.destroy();
            //     this.time.delayedCall(500, () => {
            //         explosion.destroy();
            //     })
            // })
        }
    }

    checkExplosionHits() {
        
    }
}

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    width: 800,
    height: 600,
    backgroundColor: "#242424",
    scene: GameScene,
};

new Phaser.Game(config);