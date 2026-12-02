/**
 * Flocking birds - Craig Reynolds' boids - for the 3D view: pure maths, no
 * three.js, no allocation per step.
 *
 * Every bird steers by three local rules: keep clear of the birds right next
 * to it (separation), fly the way its flock-mates nearby fly (alignment) and
 * toward where they are (cohesion). On top of that a flock has somewhere to
 * be: a home it circles over - or, a lone bird in a fresh breeze, hangs above
 * facing the wind - an altitude band, the ground to stay clear of (a callback,
 * so the islands' hills are flown over, not through) and one keep-out sphere
 * (the camera). The air drifts with the wind and the birds fly in it: a bird
 * heading upwind crabs, one matching the wind hangs still over the water.
 *
 * Data is struct-of-arrays in Float32Arrays, flocks in fixed slots of `slots`
 * birds (bird i belongs to flock i / slots, its first `size[f]` slots live).
 * Neighbours come from a uniform grid hashed into a fixed table (cell = the
 * neighbour radius, so 3 x 3 cells cover a bird's view); a bird looks at no
 * more than `maxCandidates` birds and follows at most `maxNeighbours`
 * flock-mates: a step costs about the same whether the birds are spread out
 * or bunched up, and nothing depends on the size of the lake.
 *
 * Scene axes: x and z are the lake plane (world x, y), y is up.
 */

// Math through module-level aliases: in the hot loops a global lookup per call
// is far from free in some sandboxes (in jest's vm context ~60x a local one).
const { sqrt, floor, imul, exp, atan2 } = Math;
const isFiniteNumber = Number.isFinite;

/** Scene height of the ground at (x, z), null where nothing is known (open water). */
export type GroundAt = (x: number, z: number) => number | null;

/** How the birds fly (world units ~5 m, seconds). */
export interface BoidsTuning {
  /** Birds closer than this push apart (units). */
  readonly separationRadius: number;
  /** A bird sees the others within this radius (units); also the grid's cell size. */
  readonly neighbourRadius: number;
  /** A bird lines up with and closes on at most this many flock-mates. */
  readonly maxNeighbours: number;
  /**
   * A bird looks at no more than this many birds around it (bounds the cost
   * when flocks bunch up); it keeps clear of every one of them.
   */
  readonly maxCandidates: number;
  /** Push away from a bird right next to it, fading out at `separationRadius` (units/s²). */
  readonly separation: number;
  /** Rate of matching the flock-mates' mean velocity (1/s). */
  readonly alignment: number;
  /** Pull toward the flock-mates' centre, per unit of offset (1/s²). */
  readonly cohesion: number;
  /** Rate of matching the flock's goal velocity - circling its home, holding station (1/s). */
  readonly goal: number;
  /** Airspeed limits and the speed of the goal (units/s). */
  readonly minSpeed: number;
  readonly cruiseSpeed: number;
  readonly maxSpeed: number;
  /** Fastest climb and sink (units/s). */
  readonly maxClimb: number;
  readonly maxSink: number;
  /** Cap on the steering acceleration, and separately on the safety terms (units/s²). */
  readonly maxAccel: number;
  /** Radial speed back onto the circle per unit off it (1/s). */
  readonly orbitPull: number;
  /** Speed toward the station per unit away from it, holding station (1/s). */
  readonly holdPull: number;
  /** A lone bird holding station circles this tightly (units) when the wind is too light to hang in. */
  readonly holdOrbit: number;
  /** Pull back into the altitude band per unit outside it (1/s²). */
  readonly altitude: number;
  /** Damping of the vertical speed: birds fly level unless something lifts them (1/s). */
  readonly levelling: number;
  /** Least height kept above the ground and the water (units). */
  readonly clearance: number;
  /** The ground is also read this far ahead (seconds of flight), so hills are climbed in time. */
  readonly lookAhead: number;
  /** Hard floor: a bird never gets closer than this to the ground or the water (units). */
  readonly floor: number;
  /** Push out of the keep-out sphere at its centre, fading out at its rim (units/s²). */
  readonly avoid: number;
  /** Gravity (units/s²): banking angle = atan(lateral acceleration / gravity). */
  readonly gravity: number;
  /** Steepest bank (rad) and how fast the bank follows the turn (1/s). */
  readonly maxBank: number;
  readonly bankRate: number;
  /** Longest step integrated at once (s): a longer one (a stalled tab) just loses time. */
  readonly maxStep: number;
}

/**
 * Gulls. A gull flies at ~12 m/s (2.5 units/s), stalls below ~7 m/s and
 * dives at up to ~20 m/s. Loose flocks keep ~5 wingspans (7 m) apart; a gull
 * keeps track of its flock-mates over ~35 m - far enough that a flock
 * scattered every which way finds itself again before it drifts out of
 * sight. Banking reaches ~55° in the tightest turns.
 */
export const GULL_BOIDS: BoidsTuning = {
  separationRadius: 1.4,
  neighbourRadius: 7,
  maxNeighbours: 7,
  maxCandidates: 24,
  separation: 4,
  alignment: 1.2,
  cohesion: 0.2,
  goal: 0.6,
  minSpeed: 1.5,
  cruiseSpeed: 2.5,
  maxSpeed: 3.8,
  maxClimb: 0.9,
  maxSink: 1.4,
  maxAccel: 2.4,
  orbitPull: 0.5,
  holdPull: 0.5,
  holdOrbit: 2.5,
  altitude: 0.8,
  levelling: 1.2,
  clearance: 2,
  lookAhead: 1.2,
  floor: 0.8,
  avoid: 6,
  gravity: 9.81 / 5,
  maxBank: 0.95,
  bankRate: 5,
  maxStep: 0.25,
};

/** Grid cells visited per query, the bird's own cell first (the closest birds count first). */
const CELL_DX = new Int8Array([0, 1, -1, 0, 0, 1, -1, 1, -1]);
const CELL_DZ = new Int8Array([0, 0, 0, 1, -1, 1, 1, -1, -1]);

export class Boids {
  /** Bird slots in all (flocks x slots). */
  readonly capacity: number;

  // Per bird (index = flock * slots + k): position, air velocity, bank (rad,
  // + = right wing down), each also as it was before the last step so a
  // renderer can interpolate between steps.
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly z: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  readonly bank: Float32Array;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  readonly pvx: Float32Array;
  readonly pvy: Float32Array;
  readonly pvz: Float32Array;
  readonly pbank: Float32Array;

  // Per flock, set by the owner.
  /** Live birds of the flock (its first slots); 0 = the flock is not out. */
  readonly size: Uint8Array;
  /** Home the flock keeps to (scene x, z) and how it moves (units/s). */
  readonly homeX: Float32Array;
  readonly homeZ: Float32Array;
  readonly homeVX: Float32Array;
  readonly homeVZ: Float32Array;
  /** Altitude band (scene y); the ground clearance raises it over land. */
  readonly low: Float32Array;
  readonly high: Float32Array;
  /** Radius of the circles flown round home (units); 0 = hold station into the wind. */
  readonly orbit: Float32Array;
  /** Which way round: +1 from +x toward +z (right-hand turns), -1 the other way. */
  readonly sense: Int8Array;
  /**
   * 1 = stepped in the next step. A sleeping flock (0) stands still and owes
   * its time, flown in one longer step when it next wakes (flocks out of view
   * are stepped less often).
   */
  readonly awake: Uint8Array;

  /** Drift of the air (units/s): the birds' ground track is their airspeed plus this. */
  private windX = 0;
  private windZ = 0;
  private windSpeed = 0;
  /** Keep-out sphere (centre, radius; radius 0 = none). */
  private avoidX = 0;
  private avoidY = 0;
  private avoidZ = 0;
  private avoidR = 0;

  private readonly flockOf: Uint8Array;
  /** Per bird: orbit radius factor (a loose kettle, not a ring) and a fixed unit direction to break ties. */
  private readonly orbitK: Float32Array;
  private readonly tieX: Float32Array;
  private readonly tieZ: Float32Array;
  private readonly ax: Float32Array;
  private readonly ay: Float32Array;
  private readonly az: Float32Array;
  private readonly owed: Float32Array;
  private readonly flockDt: Float32Array;
  // Hashed uniform grid (counting sort into `order`).
  private readonly mask: number;
  private readonly invCell: number;
  private readonly cellOf: Int32Array;
  private readonly order: Int32Array;
  private readonly cellStart: Int32Array;
  private readonly cellCount: Int32Array;
  private readonly visited = new Int32Array(9);

  constructor(
    readonly flockCount: number,
    readonly slots: number,
    private readonly groundAt: GroundAt | null = null,
    readonly tuning: BoidsTuning = GULL_BOIDS,
  ) {
    const n = flockCount * slots;
    this.capacity = n;
    const f32 = () => new Float32Array(n);
    this.x = f32();
    this.y = f32();
    this.z = f32();
    this.vx = f32();
    this.vy = f32();
    this.vz = f32();
    this.bank = f32();
    this.px = f32();
    this.py = f32();
    this.pz = f32();
    this.pvx = f32();
    this.pvy = f32();
    this.pvz = f32();
    this.pbank = f32();
    this.ax = f32();
    this.ay = f32();
    this.az = f32();
    this.orbitK = f32();
    this.tieX = f32();
    this.tieZ = f32();
    this.flockOf = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      this.flockOf[i] = floor(i / slots);
      const h = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
      this.orbitK[i] = 0.75 + 0.5 * (h - floor(h));
      this.tieX[i] = Math.cos(i * 2.39996);
      this.tieZ[i] = Math.sin(i * 2.39996);
    }
    this.size = new Uint8Array(flockCount);
    this.homeX = new Float32Array(flockCount);
    this.homeZ = new Float32Array(flockCount);
    this.homeVX = new Float32Array(flockCount);
    this.homeVZ = new Float32Array(flockCount);
    this.low = new Float32Array(flockCount).fill(3);
    this.high = new Float32Array(flockCount).fill(8);
    this.orbit = new Float32Array(flockCount).fill(5);
    this.sense = new Int8Array(flockCount).fill(1);
    this.awake = new Uint8Array(flockCount).fill(1);
    this.owed = new Float32Array(flockCount);
    this.flockDt = new Float32Array(flockCount);
    let table = 64;
    while (table < 2 * n) {
      table *= 2;
    }
    this.mask = table - 1;
    this.invCell = 1 / this.tuning.neighbourRadius;
    this.cellOf = new Int32Array(n);
    this.order = new Int32Array(n);
    this.cellStart = new Int32Array(table);
    this.cellCount = new Int32Array(table);
  }

  /** Birds out right now. */
  get live(): number {
    let n = 0;
    for (let f = 0; f < this.flockCount; f++) {
      n += this.size[f];
    }
    return n;
  }

  /** The air's drift (units/s): wind TOWARD (x, z). */
  setWind(x: number, z: number): void {
    this.windX = isFiniteNumber(x) ? x : 0;
    this.windZ = isFiniteNumber(z) ? z : 0;
    this.windSpeed = Math.hypot(this.windX, this.windZ);
  }

  /** A sphere the birds keep out of (the camera); radius 0 turns it off. */
  setAvoid(x: number, y: number, z: number, radius: number): void {
    const ok = isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z) && radius > 0;
    this.avoidX = ok ? x : 0;
    this.avoidY = ok ? y : 0;
    this.avoidZ = ok ? z : 0;
    this.avoidR = ok ? radius : 0;
  }

  /**
   * Sends out `count` birds of flock `f` in a loose bunch around (x, y, z)
   * (within `spread` units), flying along `heading` (rad, 0 = +x, PI/2 = +z)
   * at cruise speed with some scatter. Their previous state equals the new
   * one, so nothing streaks across the sky from wherever the flock was before.
   */
  place(f: number, count: number, x: number, y: number, z: number, heading: number, spread: number, random: () => number): void {
    const n = Math.max(0, Math.min(this.slots, floor(count)));
    this.size[f] = n;
    this.owed[f] = 0;
    this.awake[f] = 1;
    const cruise = this.tuning.cruiseSpeed;
    for (let k = 0; k < n; k++) {
      const i = f * this.slots + k;
      const a = random() * Math.PI * 2;
      const r = spread * sqrt(random());
      const h = heading + (random() - 0.5) * 0.6;
      const s = cruise * (0.9 + 0.2 * random());
      this.x[i] = this.px[i] = x + Math.cos(a) * r;
      this.y[i] = this.py[i] = y + (random() - 0.5) * spread * 0.4;
      this.z[i] = this.pz[i] = z + Math.sin(a) * r;
      this.vx[i] = this.pvx[i] = Math.cos(h) * s;
      this.vy[i] = this.pvy[i] = 0;
      this.vz[i] = this.pvz[i] = Math.sin(h) * s;
      this.bank[i] = this.pbank[i] = 0;
    }
  }

  /** Takes flock `f` out of the sky. */
  remove(f: number): void {
    this.size[f] = 0;
    this.owed[f] = 0;
  }

  /** Advances every awake flock by `dt` seconds (sleeping ones owe it). */
  step(dt: number): void {
    if (!(dt > 0)) {
      return;
    }
    const T = this.tuning;
    const h = dt > T.maxStep ? T.maxStep : dt;
    for (let f = 0; f < this.flockCount; f++) {
      if (this.size[f] === 0) {
        this.flockDt[f] = 0;
      } else if (this.awake[f]) {
        const t = h + this.owed[f];
        this.flockDt[f] = t > T.maxStep ? T.maxStep : t;
        this.owed[f] = 0;
      } else {
        this.flockDt[f] = 0;
        const owed = this.owed[f] + h;
        this.owed[f] = owed > T.maxStep ? T.maxStep : owed;
      }
    }
    this.snapshot();
    this.buildGrid();
    for (let f = 0; f < this.flockCount; f++) {
      if (this.flockDt[f] > 0) {
        const end = f * this.slots + this.size[f];
        for (let i = f * this.slots; i < end; i++) {
          this.steer(i, f);
        }
      }
    }
    for (let f = 0; f < this.flockCount; f++) {
      const fdt = this.flockDt[f];
      if (fdt > 0) {
        this.homeX[f] += this.homeVX[f] * fdt;
        this.homeZ[f] += this.homeVZ[f] * fdt;
        const bankK = 1 - exp(-T.bankRate * fdt);
        const end = f * this.slots + this.size[f];
        for (let i = f * this.slots; i < end; i++) {
          this.integrate(i, f, fdt, bankK);
        }
      }
    }
  }

  /** The state before this step, kept for interpolation (a sleeping flock stands still). */
  private snapshot(): void {
    for (let f = 0; f < this.flockCount; f++) {
      const end = f * this.slots + this.size[f];
      for (let i = f * this.slots; i < end; i++) {
        this.px[i] = this.x[i];
        this.py[i] = this.y[i];
        this.pz[i] = this.z[i];
        this.pvx[i] = this.vx[i];
        this.pvy[i] = this.vy[i];
        this.pvz[i] = this.vz[i];
        this.pbank[i] = this.bank[i];
      }
    }
  }

  /** Counting sort of the live birds into the hashed cells. */
  private buildGrid(): void {
    const count = this.cellCount;
    const start = this.cellStart;
    count.fill(0);
    const inv = this.invCell;
    for (let f = 0; f < this.flockCount; f++) {
      const end = f * this.slots + this.size[f];
      for (let i = f * this.slots; i < end; i++) {
        const c = cellHash(floor(this.x[i] * inv), floor(this.z[i] * inv), this.mask);
        this.cellOf[i] = c;
        count[c]++;
      }
    }
    let sum = 0;
    for (let c = 0; c <= this.mask; c++) {
      sum += count[c];
      start[c] = sum; // end of the cell for now; filling walks it back to the start
    }
    for (let f = 0; f < this.flockCount; f++) {
      const end = f * this.slots + this.size[f];
      for (let i = f * this.slots; i < end; i++) {
        this.order[--start[this.cellOf[i]]] = i;
      }
    }
  }

  /** Steering acceleration of bird `i` of flock `f` (into ax/ay/az). */
  private steer(i: number, f: number): void {
    const T = this.tuning;
    const x = this.x;
    const y = this.y;
    const z = this.z;
    const vx = this.vx;
    const vy = this.vy;
    const vz = this.vz;
    const xi = x[i];
    const yi = y[i];
    const zi = z[i];
    const vxi = vx[i];
    const vyi = vy[i];
    const vzi = vz[i];
    const r2 = T.neighbourRadius * T.neighbourRadius;
    const rs = T.separationRadius;
    const rs2 = rs * rs;

    // Neighbours: separation from any bird, alignment and cohesion with flock-mates.
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let mvx = 0;
    let mvy = 0;
    let mvz = 0;
    let ox = 0;
    let oy = 0;
    let oz = 0;
    let mates = 0;
    let examined = 0;
    let visitedN = 0;
    const cx = floor(xi * this.invCell);
    const cz = floor(zi * this.invCell);
    scan: for (let q = 0; q < 9; q++) {
      const cell = cellHash(cx + CELL_DX[q], cz + CELL_DZ[q], this.mask);
      let dup = false;
      for (let k = 0; k < visitedN; k++) {
        if (this.visited[k] === cell) {
          dup = true;
          break;
        }
      }
      if (dup) {
        continue; // two cells hashed to one bucket: scan it once
      }
      this.visited[visitedN++] = cell;
      const end = this.cellStart[cell] + this.cellCount[cell];
      for (let k = this.cellStart[cell]; k < end; k++) {
        const j = this.order[k];
        if (j === i) {
          continue;
        }
        if (++examined > T.maxCandidates) {
          break scan;
        }
        const dx = x[j] - xi;
        const dy = y[j] - yi;
        const dz = z[j] - zi;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r2) {
          continue;
        }
        if (d2 < rs2) {
          if (d2 > 1e-8) {
            const d = sqrt(d2);
            const w = (rs - d) / (rs * d);
            sx -= dx * w;
            sy -= dy * w;
            sz -= dz * w;
          } else {
            sx += this.tieX[i];
            sz += this.tieZ[i];
          }
        }
        if (mates < T.maxNeighbours && this.flockOf[j] === f) {
          mvx += vx[j];
          mvy += vy[j];
          mvz += vz[j];
          ox += dx;
          oy += dy;
          oz += dz;
          mates++;
        }
      }
    }
    let ax = sx * T.separation;
    let ay = sy * T.separation;
    let az = sz * T.separation;
    if (mates > 0) {
      const k = 1 / mates;
      ax += (mvx * k - vxi) * T.alignment + ox * k * T.cohesion;
      ay += (mvy * k - vyi) * T.alignment + oy * k * T.cohesion;
      az += (mvz * k - vzi) * T.alignment + oz * k * T.cohesion;
    }

    // The flock's goal, a ground velocity: circle home or hold station over it.
    // It is flown as an airspeed against the wind.
    let gx = this.homeVX[f];
    let gz = this.homeVZ[f];
    const rx = xi - this.homeX[f];
    const rz = zi - this.homeZ[f];
    const d = sqrt(rx * rx + rz * rz);
    let orbit = this.orbit[f];
    if (!(orbit > 0) && this.windSpeed < T.minSpeed) {
      orbit = T.holdOrbit; // too little wind to hang in: circle tightly instead
    }
    if (orbit > 0) {
      orbit *= this.orbitK[i];
      if (d > 1e-3) {
        const ux = rx / d;
        const uz = rz / d;
        // Round the circle near home, straight for it from afar.
        let tw = 2 - d / orbit;
        tw = tw < 0 ? 0 : tw > 1 ? 1 : tw;
        let radial = (d - orbit) * T.orbitPull;
        radial = radial > T.cruiseSpeed ? T.cruiseSpeed : radial < -T.cruiseSpeed ? -T.cruiseSpeed : radial;
        const s = this.sense[f] * T.cruiseSpeed * tw;
        gx += -uz * s - ux * radial;
        gz += ux * s - uz * radial;
      }
    } else {
      let hx = -rx * T.holdPull;
      let hz = -rz * T.holdPull;
      const hl = sqrt(hx * hx + hz * hz);
      if (hl > T.cruiseSpeed) {
        hx *= T.cruiseSpeed / hl;
        hz *= T.cruiseSpeed / hl;
      }
      gx += hx;
      gz += hz;
    }
    ax += (gx - this.windX - vxi) * T.goal;
    az += (gz - this.windZ - vzi) * T.goal;
    let m = sqrt(ax * ax + ay * ay + az * az);
    if (m > T.maxAccel) {
      const k = T.maxAccel / m;
      ax *= k;
      ay *= k;
      az *= k;
    }

    // Safety on top, with its own cap: the altitude band over the highest
    // ground here or just ahead, and the keep-out sphere.
    let ground = 0;
    if (this.groundAt) {
      const here = this.groundAt(xi, zi);
      if (here !== null && here > ground) {
        ground = here;
      }
      const ahead = this.groundAt(xi + (vxi + this.windX) * T.lookAhead, zi + (vzi + this.windZ) * T.lookAhead);
      if (ahead !== null && ahead > ground) {
        ground = ahead;
      }
    }
    let lo = this.low[f];
    if (!(lo >= ground + T.clearance)) {
      lo = ground + T.clearance;
    }
    let hi = this.high[f];
    if (!(hi >= lo + 0.5)) {
      hi = lo + 0.5;
    }
    let bx = 0;
    let by = yi < lo ? (lo - yi) * T.altitude : yi > hi ? (hi - yi) * T.altitude : 0;
    let bz = 0;
    by -= vyi * T.levelling;
    if (this.avoidR > 0) {
      const ex = xi - this.avoidX;
      const ey = yi - this.avoidY;
      const ez = zi - this.avoidZ;
      const e2 = ex * ex + ey * ey + ez * ez;
      if (e2 < this.avoidR * this.avoidR && e2 > 1e-8) {
        const e = sqrt(e2);
        const w = (T.avoid * (1 - e / this.avoidR)) / e;
        bx += ex * w;
        by += ey * w;
        bz += ez * w;
      }
    }
    m = sqrt(bx * bx + by * by + bz * bz);
    if (m > T.maxAccel) {
      const k = T.maxAccel / m;
      bx *= k;
      by *= k;
      bz *= k;
    }
    this.ax[i] = ax + bx;
    this.ay[i] = ay + by;
    this.az[i] = az + bz;
  }

  /** Applies the steering to bird `i` over `h` seconds: speed limits, bank, drift, floor. */
  private integrate(i: number, f: number, h: number, bankK: number): void {
    const T = this.tuning;
    const ax = this.ax[i];
    const az = this.az[i];
    let vx = this.vx[i] + ax * h;
    let vy = this.vy[i] + this.ay[i] * h;
    let vz = this.vz[i] + az * h;
    // Climb / sink limits first, then the airspeed: a bird too slow speeds up
    // along its heading (the climb limits are below the stall speed).
    vy = vy > T.maxClimb ? T.maxClimb : vy < -T.maxSink ? -T.maxSink : vy === vy ? vy : 0;
    const s2 = vx * vx + vy * vy + vz * vz;
    if (s2 > T.maxSpeed * T.maxSpeed) {
      const k = T.maxSpeed / sqrt(s2);
      vx *= k;
      vy *= k;
      vz *= k;
    } else if (!(s2 >= T.minSpeed * T.minSpeed)) {
      const want = sqrt(T.minSpeed * T.minSpeed - vy * vy);
      const hs = sqrt(vx * vx + vz * vz);
      if (hs > 1e-6) {
        vx *= want / hs;
        vz *= want / hs;
      } else {
        // Stalled (or broken): fly on along the bird's own fixed direction.
        vx = this.tieX[i] * want;
        vz = this.tieZ[i] * want;
      }
    }
    // Bank into the turn: the sideways part of the acceleration against gravity.
    const hs = sqrt(vx * vx + vz * vz);
    let target = 0;
    if (hs > 1e-4) {
      target = atan2((az * vx - ax * vz) / hs, T.gravity);
      target = target > T.maxBank ? T.maxBank : target < -T.maxBank ? -T.maxBank : target;
    }
    let bank = this.bank[i] + (target - this.bank[i]) * bankK;
    // Fly with the air, never into the ground or the water.
    let x = this.x[i] + (vx + this.windX) * h;
    let y = this.y[i] + vy * h;
    let z = this.z[i] + (vz + this.windZ) * h;
    let floor = 0;
    if (this.groundAt) {
      const g = this.groundAt(x, z);
      if (g !== null && g > floor) {
        floor = g;
      }
    }
    floor += T.floor;
    if (y < floor) {
      y = floor;
      if (vy < 0) {
        vy = 0;
      }
    }
    if (!(isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z) && isFiniteNumber(bank))) {
      // Never expected; a broken bird is put back over its home rather than lost.
      x = this.homeX[f];
      y = this.low[f] + T.clearance;
      z = this.homeZ[f];
      bank = 0;
    }
    this.x[i] = x;
    this.y[i] = y;
    this.z[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.bank[i] = bank;
  }
}

/** Bucket of grid cell (cx, cz) in a power-of-two table. */
function cellHash(cx: number, cz: number, mask: number): number {
  return (imul(cx, 73856093) ^ imul(cz, 19349663)) & mask;
}
