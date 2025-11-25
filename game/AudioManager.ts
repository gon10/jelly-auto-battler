type SoundName = 'pickaxe_hit' | 'sword_swing' | 'resource_depleted' | 'level_up' | 'player_hurt' | 'footstep' | 'chop' | 'crystal_hit' | 'flesh_hit' | 'magic_cast' | 'clink' | 'fireball' | 'wolf_growl' | 'bear_roar' | 'golem_slam' | 'dragon_roar';

export class AudioManager {
  private sounds: Record<SoundName, HTMLAudioElement>;
  private isMuted = false;

  constructor() {
    // Using a small set of base64 data but tuning them with playbackRate to create different sounds
    const clinkSrc = 'data:audio/wav;base64,UklGRkAAAABXQVZFZm10IBAAAAABAAIARKwAAIhYAQACABgAZGF0YSAgAAAEAAgADAATABwAJgAsADUAOgA+AEAAQgBEAEUARgBFAEMAPwA6ADUAJwAgAA0AAA==';
    const swooshSrc = 'data:audio/wav;base64,UklGRlQAAABXQVZFZm10IBAAAAABAAIARKwAAIhYAQACABgAZGF0YSBIAAAAyNz0+Pj9/wECCAoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0BBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWltcXV5fYGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn+AgYKDhIWGh4iJiouMjY6PkJGSk5SVlpeYmZqbnJ2en6ChoqOkpaanqKmqq6ytrq+wsbKztLW2t7i5uru8vb6/wMHCw8TFxsfIycrLzM3Oz9DR0tPU1dbX2Nna29zd3t/g4eLj5OXm5+jp6uvs7e7v8PHy8/T19vf4+fr7/P3+/w==';
    const popSrc = 'data:audio/wav;base64,UklGRlIAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YSxIAAD//wD/APMA8gDyAPMA8QDwAPAA8QDxAPIA8wDzAPMAAAD/AP8A/wD9APoA9wD0AOoA7gDyAPcA+QD7AP0A/QD+AP8AAQABAAAAAAEAAQAAAAEAAQABAAAAAQABAAAAAgAFAAYACgANAA4ADQAKAAcABQA=';
    const gruntSrc = 'data:audio/wav;base64,UklGRkIAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YSxIAAAAAP0A/AD3APIA6gDmANwA1QDEALsArwCgAG0AUQBEACgAFAADAP4A9ADnAMQAswCfAF4AQgAfAAMA+ADjAK8AXgA6ABYA';
    const magicSrc = 'data:audio/wav;base64,UklGRjAAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAAA//8AAP//AAD//wAA//8AAP//AAD//wAA//8AAP//AAD//wAA'; // Placeholder silence, replaced by reused pitched sounds below if needed, but keeping for key

    this.sounds = {
      pickaxe_hit: new Audio(clinkSrc), 
      clink: new Audio(clinkSrc),
      sword_swing: new Audio(swooshSrc),
      resource_depleted: new Audio(popSrc),
      level_up: new Audio('data:audio/wav;base64,UklGRlAAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YSxIAAD/AP8A8QDwAP8A/wDwAPEA/wD/APAA8QD/AP8A8QDwAP8A/wDxAPAA/wD/APEA8AD/AP8A8ADxAP8A/wDwAPEA/wD/APEA8AD/AP8A8Q=='),
      player_hurt: new Audio(gruntSrc),
      
      // Reuse and tune
      footstep: new Audio(swooshSrc), 
      chop: new Audio(popSrc),
      crystal_hit: new Audio(clinkSrc),
      flesh_hit: new Audio(gruntSrc),
      magic_cast: new Audio(clinkSrc), // reuse high pitched clink
      fireball: new Audio(swooshSrc),
      
      // Monster attack sounds - tuned versions of base sounds
      wolf_growl: new Audio(gruntSrc),    // Deep aggressive growl
      bear_roar: new Audio(gruntSrc),     // Heavy powerful roar
      golem_slam: new Audio(popSrc),      // Deep ground impact
      dragon_roar: new Audio(gruntSrc)    // Epic fiery roar
    };
  }

  play(name: SoundName, pitch: number = 1.0, volume: number = 1.0) {
    if (this.isMuted) return;
    const sound = this.sounds[name];
    if (sound) {
      // Clone node to allow overlapping sounds
      const clone = sound.cloneNode() as HTMLAudioElement;
      
      // Apply specific tuning for reused assets to make them sound different
      if (name === 'footstep') {
          clone.volume = 0.1;
          clone.playbackRate = 2.0; // fast quiet swoosh = step
      } else if (name === 'chop') {
          clone.volume = 0.5;
          clone.playbackRate = 0.6; // lower pitch pop = thud/chop
      } else if (name === 'crystal_hit') {
          clone.volume = 0.4;
          clone.playbackRate = 1.5; // high pitch clink
      } else if (name === 'magic_cast') {
          clone.volume = 0.3;
          clone.playbackRate = 0.5; // slowed down clink = shimmering?
      } else if (name === 'flesh_hit') {
          clone.volume = 0.6;
          clone.playbackRate = 1.2;
      } else if (name === 'fireball') {
          clone.volume = 0.4;
          clone.playbackRate = 0.5; // whoosh
      } else if (name === 'wolf_growl') {
          clone.volume = 0.5;
          clone.playbackRate = 0.6; // Deep aggressive growl
      } else if (name === 'bear_roar') {
          clone.volume = 0.7;
          clone.playbackRate = 0.4; // Heavy powerful roar
      } else if (name === 'golem_slam') {
          clone.volume = 0.8;
          clone.playbackRate = 0.3; // Deep ground impact
      } else if (name === 'dragon_roar') {
          clone.volume = 0.9;
          clone.playbackRate = 0.35; // Epic fiery roar
      } else {
          clone.volume = volume;
          clone.playbackRate = pitch;
      }

      clone.play().catch(error => {});
    }
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
  }
}