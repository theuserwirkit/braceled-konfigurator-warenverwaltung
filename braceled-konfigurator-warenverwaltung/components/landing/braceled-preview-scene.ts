import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  Color,
  CircleGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  HemisphereLight,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Scene,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three"
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js"
import { EFFECTS, LARGE_PRINT_MARGIN, MAX_BANDS, PRINTS, PRINT_WINDOW, type EffectId, type Vote } from "./braceled-preview-options"
import { getEffectCue, getEffectDuration, TIMER_SECONDS, type EffectCue } from "./braceled-preview-effects"
import { GRUPPEN_MAX } from "@/lib/konfigurator/gruppen-config"
import { crowdPointCount, MAX_CROWD_POINTS, sceneLight, showBandLight, timelinePosition, type ShowScene } from "@/lib/konfigurator/show-design"
import { paintPrint } from "./braceled-preview-prints"

const TAU = 2 * Math.PI
const MM = 1 / 24
const STRAP_HALF_THICKNESS = 0.054
const STRAP_ROUNDNESS = 0.40
const JOINT_HEIGHT = 8.3 * MM
const PROFILE_STEPS = 32
const WIDTH = 76 * MM / 2 - STRAP_HALF_THICKNESS
const DEPTH = (70 * MM - 0.419) / 2
const DIFFUSER_EDGE = 1.13
const ROUNDNESS = 0.62
const BODY_RADIUS = 1.75
const BODY_HALF_HEIGHT = 0.61
const BAND_GAP = 0.46
const GRID = [
  [1, 1], [2, 1], [1, 0], [2, 0], [1, 2], [2, 2],
  [0, 1], [3, 1], [0, 0], [3, 0], [0, 2], [3, 2],
] as const

export type PreviewState = {
  count: number
  print: number
  effect: EffectId
  playing: boolean
  reducedMotion: boolean
  sequence: number
  winner: number
  votes: Vote[]
  artwork?: DesignerArtwork | null
  show?: { scene: ShowScene; seconds: number; sizes: number[] }
  lighting?: readonly ShowScene[]
}

export type DesignerArtwork = {
  image: HTMLImageElement
  size: number
  horizontal: number
  vertical: number
}

function smooth(from: number, to: number, value: number) {
  const weight = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return weight * weight * (3 - 2 * weight)
}

function bandPoint(angle: number, radial: number, height: number) {
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  const normalLength = Math.hypot(sin / WIDTH, cos / DEPTH)
  return [
    sin * WIDTH + radial * sin / WIDTH / normalLength,
    height,
    Math.sign(cos) * Math.abs(cos) ** 0.90 * DEPTH + radial * cos / DEPTH / normalLength,
  ]
}

function signedPower(value: number, exponent: number) {
  return Math.sign(value) * Math.abs(value) ** exponent
}

function diffuserFullness(angle: number) {
  const arc = Math.max(0, 1 - (angle / DIFFUSER_EDGE) ** 2)
  return arc * smooth(0, 0.28, arc)
}

function diffuserHeight(fullness: number, y: number) {
  return JOINT_HEIGHT + ((y < 0 ? 14 : 13) * MM - JOINT_HEIGHT) * fullness
}

function diffuserRoundness(fullness: number) {
  return STRAP_ROUNDNESS + (ROUNDNESS - STRAP_ROUNDNESS) * smooth(0, 0.42, fullness)
}

function diffuserPoint(angle: number, profile: number, offset = 0) {
  const fullness = diffuserFullness(angle)
  const roundness = diffuserRoundness(fullness)
  const y = signedPower(Math.sin(profile), roundness)
  const thickness = STRAP_HALF_THICKNESS + (0.355 - STRAP_HALF_THICKNESS) * fullness
  const radial = thickness * signedPower(Math.cos(profile), roundness) + 0.010 * fullness
  return bandPoint(angle, radial + offset, y * diffuserHeight(fullness, y))
}

function strapPoint(angle: number, profile: number) {
  const shoulder = smooth(0.04, 0.40, Math.cos(angle))
  const height = (7.3 + shoulder) * MM
  return bandPoint(
    angle,
    STRAP_HALF_THICKNESS * signedPower(Math.cos(profile), STRAP_ROUNDNESS),
    height * signedPower(Math.sin(profile), STRAP_ROUNDNESS),
  )
}

function surface(
  columns: number,
  rows: number,
  point: (u: number, v: number) => number[],
  closedProfile = false,
) {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const stride = closedProfile ? rows : rows + 1
  for (let i = 0; i <= columns; i++) {
    for (let j = 0; j < stride; j++) {
      positions.push(...point(i / columns, j / rows))
      uvs.push(i / columns, j / rows)
      if (i === columns || j === rows) continue
      const nextJ = (j + 1) % stride
      const a = i * stride + j
      const b = (i + 1) * stride + j
      const c = i * stride + nextJ
      const d = (i + 1) * stride + nextJ
      indices.push(a, b, c, b, d, c)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3))
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function smoothJoint(shell: BufferGeometry, strap: BufferGeometry) {
  const shellNormals = shell.getAttribute("normal")
  const strapNormals = strap.getAttribute("normal")
  const a = new Vector3()
  const b = new Vector3()
  for (const [shellEnd, strapEnd] of [[0, strapNormals.count - PROFILE_STEPS], [shellNormals.count - PROFILE_STEPS, 0]]) {
    for (let i = 0; i < PROFILE_STEPS; i++) {
      a.fromBufferAttribute(shellNormals, shellEnd + i)
      b.fromBufferAttribute(strapNormals, strapEnd + i)
      a.add(b).normalize()
      shellNormals.setXYZ(shellEnd + i, a.x, a.y, a.z)
      strapNormals.setXYZ(strapEnd + i, a.x, a.y, a.z)
    }
  }
}

function pointOnFace(x: number, y: number, inside: boolean, offset: number) {
  const pointAt = (angle: number) => {
    const fullness = diffuserFullness(angle)
    const normalizedHeight = Math.max(-1, Math.min(1, y / diffuserHeight(fullness, y)))
    const slope = Math.asin(signedPower(normalizedHeight, 1 / diffuserRoundness(fullness)))
    return diffuserPoint(angle, inside ? Math.PI - slope : slope, offset)
  }
  let left = -DIFFUSER_EDGE
  let right = DIFFUSER_EDGE
  for (let step = 0; step < 21; step++) {
    const angle = (left + right) / 2
    if (pointAt(angle)[0] < x) left = angle
    else right = angle
  }
  return pointAt((left + right) / 2)
}

function printWindowSurface() {
  return surface(64, 20, (u, v) => {
    const x = (u - 0.5) * PRINT_WINDOW.width * MM
    const y = ((v - 0.5) * PRINT_WINDOW.height - 1) * MM
    return pointOnFace(x, y, false, 0.008)
  })
}

function insetCurve(points: Vector3[], margin: number, steps: number) {
  const distances = [0]
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + points[i].distanceTo(points[i - 1]))
  }
  const length = distances[distances.length - 1]
  let end = 1
  return Array.from({ length: steps + 1 }, (_, i) => {
    const distance = margin + i / steps * (length - 2 * margin)
    while (distances[end] < distance) end++
    const fraction = (distance - distances[end - 1]) / (distances[end] - distances[end - 1])
    return points[end - 1].clone().lerp(points[end], fraction)
  })
}

function largePrintSurface() {
  const columns = 80
  const rows = 24
  const margin = LARGE_PRINT_MARGIN * MM
  const vertical = Array.from({ length: columns + 1 }, (_, i) => {
    const angle = (2 * i / columns - 1) * DIFFUSER_EDGE
    const fullness = diffuserFullness(angle)
    const bottom = -diffuserHeight(fullness, -1) + margin
    const top = diffuserHeight(fullness, 1) - margin
    return Array.from({ length: rows + 1 }, (_, j) => {
      const y = bottom + (top - bottom) * j / rows
      const height = y / diffuserHeight(fullness, y)
      const profile = Math.asin(signedPower(height, 1 / diffuserRoundness(fullness)))
      return new Vector3().fromArray(diffuserPoint(angle, profile, 0.008))
    })
  })
  const horizontal = Array.from({ length: rows + 1 }, (_, j) =>
    insetCurve(vertical.map((column) => column[j]), margin, columns),
  )
  return surface(columns, rows, (u, v) =>
    horizontal[Math.round(v * rows)][Math.round(u * columns)].toArray(),
  )
}

function insidePatch(x: number, y: number, width: number, height: number, lift: number, columns = 14, rows = 8) {
  return surface(columns, rows, (u, v) =>
    pointOnFace(x + (0.5 - u) * width, y + (v - 0.5) * height, true, lift),
  )
}

function joinedGeometry(parts: BufferGeometry[]) {
  const geometry = mergeGeometries(parts)
  for (const part of parts) part.dispose()
  geometry.computeVertexNormals()
  return geometry
}

function batteryDisc(y: number, innerRadius: number, outerRadius: number, lift: number) {
  return surface(64, innerRadius ? 4 : 18, (u, v) => {
    const radius = innerRadius + v * (outerRadius - innerRadius)
    const angle = u * TAU
    return pointOnFace(radius * Math.cos(angle), y + radius * 0.95 * Math.sin(angle), true, lift)
  })
}

function insidePanel(left: number, right: number, lift: number) {
  return surface(20, 24, (u, v) => {
    const x = right + u * (left - right)
    const height = 2 * v - 1
    const fullness = diffuserFullness(Math.asin(x / WIDTH))
    return pointOnFace(x, height * diffuserHeight(fullness, height) * 0.94, true, lift)
  })
}

function mountedScrews(geometry: BufferGeometry, lift: number) {
  const positions = [-1.18, 1.18].flatMap((x) => [-0.204, 0.204].map((y) => {
    const part = geometry.clone()
    const position = new Vector3().fromArray(pointOnFace(x, y, true, lift))
    const dx = new Vector3().fromArray(pointOnFace(x + 0.01, y, true, lift)).sub(position)
    const dy = new Vector3().fromArray(pointOnFace(x, y + 0.01, true, lift)).sub(position)
    const normal = dy.cross(dx).normalize()
    const screw = new Group()
    screw.position.copy(position)
    screw.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), normal)
    screw.updateMatrix()
    return part.applyMatrix4(screw.matrix)
  }))
  geometry.dispose()
  return joinedGeometry(positions)
}

function screwSlot() {
  const slot = new Shape()
  const shaft = 0.004
  const arm = 0.023
  slot.moveTo(-shaft, -arm)
  for (const [x, y] of [
    [shaft, -arm], [shaft, -shaft], [arm, -shaft], [arm, shaft], [shaft, shaft],
    [shaft, arm], [-shaft, arm], [-shaft, shaft], [-arm, shaft], [-arm, -shaft], [-shaft, -shaft],
  ]) {
    slot.lineTo(x, y)
  }
  slot.closePath()
  return new ShapeGeometry(slot).rotateZ(0.28)
}

function roundBox(width: number, height: number, radius: number, depth: number) {
  const x = -width / 2
  const y = -height / 2
  const shape = new Shape()
  shape.moveTo(x + radius, y)
  shape.lineTo(x + width - radius, y)
  shape.quadraticCurveTo(x + width, y, x + width, y + radius)
  shape.lineTo(x + width, y + height - radius)
  shape.quadraticCurveTo(x + width, y + height, x + width - radius, y + height)
  shape.lineTo(x + radius, y + height)
  shape.quadraticCurveTo(x, y + height, x, y + height - radius)
  shape.lineTo(x, y + radius)
  shape.quadraticCurveTo(x, y, x + radius, y)
  return new ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSegments: 2, bevelSize: 0.004, bevelThickness: 0.004, curveSegments: 7,
  })
}

function spotTexture() {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext("2d")!
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, "rgba(255,255,255,1)")
  gradient.addColorStop(0.36, "rgba(255,255,255,0.58)")
  gradient.addColorStop(0.73, "rgba(255,255,255,0.14)")
  gradient.addColorStop(1, "rgba(255,255,255,0)")
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
  return new CanvasTexture(canvas)
}

function makeBandMaterial(color: Color, power: { value: number }, strap = false) {
  const material = new MeshPhysicalMaterial(strap
    ? { color: 0xc2c5d1, roughness: 0.56, clearcoat: 0.15, clearcoatRoughness: 0.5 }
    : { color: 0xe1dce5, roughness: 0.33, clearcoat: 0.33, clearcoatRoughness: 0.38 },
  )
  material.customProgramCacheKey = () => strap ? "braceled-strap" : "braceled-diffuser"
  material.onBeforeCompile = (shader) => {
    shader.uniforms.ledColor = { value: color }
    shader.uniforms.ledPower = power
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBracePosition;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBracePosition = position;")
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vBracePosition;
        uniform vec3 ledColor;
        uniform float ledPower;
      `)
      .replace("#include <opaque_fragment>", strap ? `
        float spill = ledPower * (0.022 + 0.115 * smoothstep(-1.2, 0.78, vBracePosition.z));
        outgoingLight = mix(outgoingLight, 0.22 * outgoingLight + 0.54 * ledColor, min(0.4, spill));
        #include <opaque_fragment>
      ` : `
        float x = abs(vBracePosition.x);
        float y = vBracePosition.y;
        // The video shows two visible hot spots, at about 29% and 71% of the front width.
        vec2 ledOffset = vec2((x - 0.656) / 0.106, (y + 0.008) / 0.127);
        float distanceToLed = dot(ledOffset, ledOffset);
        float core = exp(-distanceToLed);
        float halo = exp(-distanceToLed * 0.18);
        vec2 bodyOffset = vec2(x / 1.25, y / 0.52);
        float spread = exp(-dot(bodyOffset, bodyOffset) * 0.74);
        float facing = smoothstep(0.34, 1.17, vBracePosition.z);
        float power = ledPower * facing;
        float coverage = clamp(power * (0.30 * spread + 0.58 * halo + 0.29 * core), 0.0, 0.98);
        vec3 glow = ledColor * (0.36 + 0.54 * spread + 0.82 * halo) + vec3(core * 1.30);
        outgoingLight = mix(outgoingLight * (1.0 - 0.10 * facing), glow, coverage);
        outgoingLight += ledColor * power * (0.11 * spread + 0.11 * halo);
        #include <opaque_fragment>
      `)
  }
  return material
}

const violet = new Color("#972fff")
const pink = new Color("#f62eaf")
const ice = new Color("#27c8ff")
const amber = new Color("#ffba5a")
const green = new Color("#0ee895")
const red = new Color("#ff2637")
const blue = new Color("#647bff")
const zoneColors = [violet, ice, green]
const cycleColors = [pink, ice, green]
const animatedEffects = new Set<EffectId>(EFFECTS.filter((effect) => effect.animated).map((effect) => effect.id))

function lightBand(state: PreviewState, index: number, time: number, cue: EffectCue, color: Color) {
  const [, row] = GRID[index]
  const rhythm = (phase: number) => 0.5 + 0.5 * Math.cos(phase * TAU)

  switch (state.effect) {
    case "pulse":
      color.copy(pink)
      return 0.16 + 1.73 * rhythm(time / 1.6)
    case "wave": {
      const age = (time + 2.1 - row * 0.49) % 2.1
      const wave = 1 - smooth(0.06, 0.45, age)
      color.copy(blue).lerp(ice, wave)
      return 0.015 + wave * 1.87
    }
    case "cycle": {
      const beat = time / 0.9
      const group = (row + Math.floor(beat)) % 3
      color.copy(cycleColors[group]).lerp(cycleColors[(group + 1) % 3], smooth(0.64, 1, beat % 1))
      return 1.64
    }
    case "zones":
      color.copy(zoneColors[row])
      return 1.62
    case "vote": {
      const vote = state.votes[index]
      color.copy(vote === "yes" ? green : red)
      return vote ? 1.75 : 0
    }
    case "winner":
      if (cue === "blink") {
        color.copy(ice)
        return Math.floor(time * 4) % 2 === 0 ? 1.80 : 0
      }
      color.copy(amber)
      return cue === "winner" && index === state.winner % state.count ? 1.97 : 0
    case "timer":
      color.copy(green).lerp(amber, smooth(1.15, 1.52, time)).lerp(red, smooth(2.8, TIMER_SECONDS - 0.38, time))
      return 1.65
    case "steady":
      color.copy(pink)
      return 1.79
  }
}

export function createBraceledScene(
  canvas: HTMLCanvasElement,
  initial: PreviewState,
  onAvailable: (available: boolean) => void,
  onCue: (cue: EffectCue) => void,
  groupGrid?: HTMLElement,
) {
  const renderer = new WebGLRenderer({
    canvas, alpha: true, antialias: true, powerPreference: "low-power",
  })
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.04
  renderer.setClearColor(0, 0)

  const scene = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 80)
  scene.add(new HemisphereLight(0xd0dcff, 0x4c255c, 0.77))
  const key = new DirectionalLight(0xf5e7ff, 1.23)
  key.position.set(-3, 5, 3)
  const rim = new DirectionalLight(0x8dbfff, 1.98)
  rim.position.set(2, 2, -4)
  const fill = new DirectionalLight(0xcc8eff, 0.52)
  fill.position.set(5, 0, 1)
  scene.add(key, rim, fill)

  const shell = surface(96, PROFILE_STEPS, (u, v) => diffuserPoint((2 * u - 1) * DIFFUSER_EDGE, v * TAU), true)
  const strapGeometry = surface(106, PROFILE_STEPS, (u, v) =>
    strapPoint(DIFFUSER_EDGE + u * (TAU - 2 * DIFFUSER_EDGE), v * TAU), true,
  )
  smoothJoint(shell, strapGeometry)
  const logoSurface = printWindowSurface()
  const largeSurface = largePrintSurface()
  const buttonGeometry = roundBox(0.258, 0.065, 0.027, 0.010)
  const buttonMaterial = new MeshStandardMaterial({ color: 0xbbbac6, roughness: 0.49 })
  const panelMaterial = new MeshPhysicalMaterial({ color: 0xd6d4dd, roughness: 0.48, clearcoat: 0.17 })
  const lidMaterial = new MeshPhysicalMaterial({ color: 0xc9c7d3, roughness: 0.50, clearcoat: 0.17 })
  const seamMaterial = new MeshStandardMaterial({ color: 0x898592, roughness: 0.53 })
  const darkerMaterial = new MeshStandardMaterial({ color: 0x77747d, roughness: 0.48 })
  const screwMaterial = new MeshStandardMaterial({ color: 0xe1ddd6, metalness: 0.43, roughness: 0.30 })
  const markingsMaterial = new MeshBasicMaterial({
    visible: false, transparent: true, alphaTest: 0.05, depthWrite: false, opacity: 0.78, toneMapped: false,
  })
  // The V2 drawing is rotated to follow the long axis of the inner housing.
  const markings = new Mesh(insidePatch(0, 0, 2.61, 1.073, -0.029, 80, 24), markingsMaterial)
  markings.renderOrder = 2
  const rearParts = [
    new Mesh(insidePanel(-0.486, 0.486, -0.011), seamMaterial),
    new Mesh(insidePanel(-0.474, 0.474, -0.020), panelMaterial),
    new Mesh(batteryDisc(0, 0.422, 0.466, -0.026), panelMaterial),
    new Mesh(batteryDisc(0, 0.420, 0.443, -0.032), seamMaterial),
    new Mesh(batteryDisc(0, 0, 0.422, -0.037), lidMaterial),
    new Mesh(insidePatch(0, -0.454, 0.125, 0.095, -0.030), panelMaterial),
    new Mesh(batteryDisc(-0.446, 0.022, 0.046, -0.039), seamMaterial),
    new Mesh(batteryDisc(-0.446, 0, 0.022, -0.042), screwMaterial),
    new Mesh(joinedGeometry([-1.04, 1.04].map((x) => insidePanel(x - 0.007, x + 0.007, -0.015))), seamMaterial),
    new Mesh(mountedScrews(new CircleGeometry(0.051, 20), -0.014), seamMaterial),
    new Mesh(mountedScrews(new CircleGeometry(0.041, 20), -0.022), screwMaterial),
    new Mesh(mountedScrews(screwSlot(), -0.024), darkerMaterial),
    markings,
  ]
  const printMaterial = new MeshBasicMaterial({
    transparent: true, alphaTest: 0.02, depthWrite: false, toneMapped: false,
  })
  const halo = spotTexture()
  let disposed = false
  const markingsTexture = new TextureLoader().load("/images/landing/braceled-v2-markings.png", (texture) => {
    if (disposed) return
    texture.colorSpace = SRGBColorSpace
    texture.anisotropy = 4
    markingsMaterial.map = texture
    markingsMaterial.visible = true
    markingsMaterial.needsUpdate = true
    schedule()
  })
  const artworkCanvas = document.createElement("canvas")
  artworkCanvas.width = PRINT_WINDOW.width * 20
  artworkCanvas.height = PRINT_WINDOW.height * 20
  const artworkTexture = new CanvasTexture(artworkCanvas)
  artworkTexture.colorSpace = SRGBColorSpace
  artworkTexture.anisotropy = 4
  const printTextures = initial.artwork === undefined ? PRINTS.map((item, i) => {
    const artwork = document.createElement("canvas")
    artwork.width = item.paper ? 768 : PRINT_WINDOW.width * 20
    artwork.height = item.paper ? 288 : PRINT_WINDOW.height * 20
    const texture = new CanvasTexture(artwork)
    texture.colorSpace = SRGBColorSpace
    texture.anisotropy = 4
    void paintPrint(artwork, i).then(() => {
      if (disposed) return
      texture.needsUpdate = true
      if (appliedPrint === i) schedule()
    })
    return texture
  }) : []
  const floor = new PlaneGeometry(1, 1)
  const crowdPositions = initial.show ? new Float32BufferAttribute(
    Array.from({ length: MAX_CROWD_POINTS }, (_, i) => {
      const x = (i * 0.618033 + 0.37) % 1
      const y = (i * 0.754878 + 0.61) % 1
      const depth = (i * 0.56984 + 0.13) % 1
      return [(x - 0.5) * 3.38, 0.51 + y * 0.82, -1.45 - depth * 0.66]
    }).flat(), 3,
  ) : null
  const shadowMaterial = new MeshBasicMaterial({
    map: halo, color: 0x090511, transparent: true, opacity: 0.88, depthWrite: false, toneMapped: false,
  })

  const bands = Array.from({ length: initial.show ? GRUPPEN_MAX : MAX_BANDS }, () => {
    const group = new Group()
    const product = new Group()
    const hue = new Color()
    const power = { value: 1 }
    const body = new Mesh(shell, makeBandMaterial(hue, power))
    const strap = new Mesh(strapGeometry, makeBandMaterial(hue, power, true))
    const decal = new Mesh(logoSurface, printMaterial)
    decal.renderOrder = 3

    const button = new Mesh(buttonGeometry, buttonMaterial)
    button.rotation.x = -Math.PI / 2
    button.position.set(0, 0.538, DEPTH + 0.014)

    product.add(strap, body, decal, button)
    for (const part of rearParts) product.add(part.clone())

    const shadow = new Mesh(floor, shadowMaterial)
    shadow.rotation.x = -Math.PI / 2
    shadow.position.y = -0.62
    shadow.scale.set(4.1, 3.22, 1)
    const glow = new Mesh(floor, new MeshBasicMaterial({
      map: halo, color: violet, transparent: true, depthWrite: false, toneMapped: false, blending: AdditiveBlending,
    }))
    glow.rotation.x = -Math.PI / 2
    glow.position.set(0, -0.61, 0.84)
    glow.scale.set(4.0, 2.92, 1)
    glow.renderOrder = 1

    const crowd = crowdPositions ? new Points(new BufferGeometry(), new PointsMaterial({
      map: halo, transparent: true, depthWrite: false, toneMapped: false, sizeAttenuation: false,
      vertexColors: true, blending: AdditiveBlending, opacity: 0.75,
    })) : null
    const crowdColors = crowd ? new Float32BufferAttribute(new Float32Array(MAX_CROWD_POINTS * 4), 4) : null
    if (crowd && crowdPositions) {
      crowd.geometry.setAttribute("position", crowdPositions)
      if (crowdColors) crowd.geometry.setAttribute("color", crowdColors)
      if (groupGrid) crowd.position.y = -0.22
      group.add(crowd)
    }
    group.add(shadow, glow, product)
    scene.add(group)
    return { group, product, glow, hue, power, body, strap, decal, crowd, crowdColors }
  })

  let state = initial
  let yaw = -0.28
  let pitch = 0
  let last = 0
  let effectTime = 0
  let lastCue: EffectCue = null
  let view = initial.count
  let frameId = 0
  let inView = false
  let contextLost = false
  let appliedPrint = -1
  let appliedArtwork: DesignerArtwork | null | undefined
  let drawn = false
  const size = new Vector2()
  const target = new Vector3()
  const mixColor = new Color()
  const pointColor = new Color()
  let aspect = 1

  function schedule() {
    if (!frameId && inView && !document.hidden && !contextLost) {
      frameId = requestAnimationFrame(render)
    }
  }

  function render(now: number) {
    frameId = 0
    const elapsed = last ? (now - last) / 1000 : 0.016
    const dt = Math.min(0.032, elapsed)
    last = now
    const duration = getEffectDuration(state.effect)
    const animate = state.playing && animatedEffects.has(state.effect)
    const viewDelta = state.count - view
    view = state.show || state.reducedMotion || Math.abs(viewDelta) < 0.015
      ? state.count : view + viewDelta * (1 - Math.exp(-dt * 8))
    const waitingForBands = effectTime === 0 && view !== state.count
    if (animate && !waitingForBands) effectTime = Math.min(duration, effectTime + elapsed)
    const cue = getEffectCue(state.effect, effectTime)
    if (cue !== lastCue) {
      lastCue = cue
      onCue(cue)
    }
    const framing = smooth(1, 6, view)
    const lightingDuration = state.lighting?.reduce((sum, scene) => sum + scene.seconds, 0) ?? 0
    const lightingPosition = state.lighting && lightingDuration > 0
      ? timelinePosition(state.lighting, effectTime % lightingDuration)
      : null
    const lighting = lightingPosition && state.lighting
      ? { scene: state.lighting[lightingPosition.index], seconds: lightingPosition.elapsed }
      : state.show

    if (state.artwork !== undefined) {
      if (appliedArtwork !== state.artwork) {
        appliedArtwork = state.artwork
        for (const band of bands) band.decal.visible = Boolean(appliedArtwork)
        if (appliedArtwork) {
          const { image, size, horizontal, vertical } = appliedArtwork
          const ctx = artworkCanvas.getContext("2d")!
          const { width, height } = artworkCanvas
          const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight) * size / 100
          const imageWidth = image.naturalWidth * scale
          const imageHeight = image.naturalHeight * scale
          const x = (width - imageWidth) * (horizontal + 100) / 200
          const y = (height - imageHeight) * (vertical + 100) / 200
          ctx.clearRect(0, 0, width, height)
          ctx.drawImage(image, x, y, imageWidth, imageHeight)
          artworkTexture.needsUpdate = true
          printMaterial.map = artworkTexture
          printMaterial.opacity = 0.77
          printMaterial.needsUpdate = true
        }
      }
    } else if (appliedPrint !== state.print) {
      appliedPrint = state.print
      const largePrint = Boolean(PRINTS[appliedPrint].paper)
      printMaterial.map = printTextures[appliedPrint]
      printMaterial.opacity = largePrint ? 0.63 : 0.77
      printMaterial.needsUpdate = true
      for (const band of bands) band.decal.geometry = largePrint ? largeSurface : logoSurface
    }

    const verticalAngle = 0.39 + framing * 0.19 + pitch
    const sin = Math.sin(verticalAngle)
    const cos = Math.cos(verticalAngle)
    // Use camera-plane spacing so rows stay clear of one another as the bands rotate.
    const bandHalfHeight = BODY_RADIUS * sin + BODY_HALF_HEIGHT * cos
    const stepX = 2 * BODY_RADIUS + BAND_GAP
    const stepY = 2 * bandHalfHeight + BAND_GAP + (state.show ? 0.48 : 0)
    const showColumns = Math.min(5, Math.ceil(Math.sqrt(state.count * Math.min(1.8, aspect))))
    const showRows = Math.ceil(state.count / showColumns)
    const gridRect = groupGrid ? canvas.getBoundingClientRect() : undefined
    const slots = groupGrid ? Array.from(groupGrid.querySelectorAll<HTMLElement>("[data-show-band]"),
      (element) => element.getBoundingClientRect()) : []
    const unitsPerPixel = slots.length ? Math.max(
      (2 * BODY_RADIUS + 0.68) / Math.max(1, slots[0].width),
      (2 * bandHalfHeight + 1.12) / Math.max(1, slots[0].height),
    ) : 0
    let left = Infinity
    let right = -Infinity
    let bottom = Infinity
    let top = -Infinity

    bands.forEach((band, i) => {
      const show = state.show
      const [column, row] = show ? [i % showColumns, Math.floor(i / showColumns)] : GRID[i]
      const slot = slots[i]
      if (show && (i >= state.count || (gridRect && !slot))) {
        band.group.visible = false
        return
      }
      const rowBands = Math.min(showColumns, state.count - row * showColumns)
      const x = slot && gridRect
        ? (slot.left + slot.width / 2 - gridRect.left - gridRect.width / 2) * unitsPerPixel
        : (column - (show ? (rowBands - 1) / 2 : 1)) * stepX
      const up = slot && gridRect
        ? (gridRect.top + gridRect.height / 2 - slot.top - slot.height * 0.57) * unitsPerPixel
        : ((show ? (showRows - 1) / 2 : 1) - row) * stepY
      // Move the camera first, then bring the band up to scale in its own slot.
      const fit = show || i === 0 ? 1 : smooth(i, i + 0.56, view)
      const halfWidth = BODY_RADIUS * fit
      const halfHeight = bandHalfHeight * fit
      left = Math.min(left, x * fit - halfWidth)
      right = Math.max(right, x * fit + halfWidth)
      bottom = Math.min(bottom, up * fit - halfHeight)
      top = Math.max(top, up * fit + halfHeight)

      const appear = show || i === 0 ? 1 : smooth(i + 0.56, i + 1, view)
      band.group.visible = appear > 0.002
      if (!band.group.visible) return
      band.group.position.set(x, up * cos, -up * sin)
      band.group.scale.setScalar(appear)
      band.product.rotation.y = yaw + (slot ? 0 : framing * ((column - 1.5) * 0.04 - (row - 1) * 0.055))
      if (lighting) {
        const { scene, seconds } = lighting
        const light = sceneLight(scene, i, seconds, state.reducedMotion)
        const front = showBandLight(light, i, 0, seconds, scene.seconds, state.reducedMotion)
        band.hue.set(front.color)
        if (front.nextColor && front.mix) band.hue.lerp(mixColor.set(front.nextColor), front.mix)
        band.power.value = front.power * 1.82
        if (show && band.crowd && band.crowdColors) {
          const density = crowdPointCount(show.sizes[i])
          band.crowd.geometry.setDrawRange(0, density)
          band.crowd.material.size = 11 - Math.min(4, density / 28)
          pointColor.copy(band.hue)
          for (let point = 0; point < density; point++) {
            let power = light.crowd
            if (light.voteOptions || light.strobeSpeed) {
              const signal = showBandLight(light, i, point + 1, seconds, scene.seconds, state.reducedMotion, true)
              pointColor.set(signal.color)
              power = signal.power
            }
            band.crowdColors.setXYZW(point, pointColor.r, pointColor.g, pointColor.b, power)
          }
          band.crowdColors.needsUpdate = true
        }
      } else {
        band.power.value = state.effect === "winner" && waitingForBands
          ? 0
          : lightBand(state, i, effectTime, cue, band.hue)
      }

      band.glow.material.color.copy(band.hue)
      band.glow.material.opacity = Math.min(0.29, 0.15 * band.power.value)
      band.glow.position.x = Math.sin(band.product.rotation.y) * 0.86
      band.glow.position.z = Math.cos(band.product.rotation.y) * 0.86
    })

    const middle = gridRect ? 0 : (bottom + top) * 0.5 + (state.show ? 0.12 : -0.045)
    target.set(gridRect ? 0 : (left + right) * 0.5, middle * cos, -middle * sin)
    camera.position.set(target.x, target.y + 19 * sin, target.z + 19 * cos)
    camera.lookAt(target)
    const halfViewHeight = gridRect ? Math.max(1, gridRect.height * unitsPerPixel / 2)
      : Math.max((top - bottom) * 0.5 + (state.show ? 0.65 : 0.42), ((right - left) * 0.5 + 0.52) / aspect)
    const halfViewWidth = halfViewHeight * aspect
    camera.top = halfViewHeight
    camera.bottom = -halfViewHeight
    camera.left = -halfViewWidth
    camera.right = halfViewWidth
    camera.updateProjectionMatrix()

    renderer.render(scene, camera)
    if (!drawn) {
      drawn = true
      onAvailable(true)
    }
    if (view !== state.count || (animate && effectTime < duration)) schedule()
    else last = 0
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas
    if (!width || !height) return
    const ratio = Math.min(window.devicePixelRatio || 1, 1.8,
      renderer.capabilities.maxTextureSize / Math.max(width, height), Math.sqrt(5000000 / (width * height)))
    renderer.getSize(size)
    if (size.x !== width || size.y !== height || renderer.getPixelRatio() !== ratio) {
      renderer.setPixelRatio(ratio)
      renderer.setSize(width, height, false)
      aspect = width / height
    }
    schedule()
  }

  function cancelFrame() {
    cancelAnimationFrame(frameId)
    frameId = 0
    last = 0
  }

  function onVisibility() {
    if (document.hidden) cancelFrame()
    else schedule()
  }

  function onContextLost(event: Event) {
    event.preventDefault()
    contextLost = true
    drawn = false
    cancelFrame()
    onAvailable(false)
  }

  function onContextRestore() {
    contextLost = false
    schedule()
  }

  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(canvas)
  const visibilityObserver = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting
    if (inView) resize()
    else cancelFrame()
  })
  visibilityObserver.observe(canvas)

  document.addEventListener("visibilitychange", onVisibility)
  canvas.addEventListener("webglcontextlost", onContextLost)
  canvas.addEventListener("webglcontextrestored", onContextRestore)

  return {
    update(next: PreviewState) {
      if (next.sequence !== state.sequence || next.lighting !== state.lighting) {
        effectTime = 0
        last = 0
        lastCue = null
      }
      state = next
      schedule()
    },
    rotate(horizontal: number, vertical = 0) {
      yaw = (yaw + horizontal) % TAU
      pitch = Math.max(-0.16, Math.min(0.29, pitch + vertical))
      schedule()
    },
    dispose() {
      disposed = true
      cancelFrame()
      resizeObserver.disconnect()
      visibilityObserver.disconnect()
      document.removeEventListener("visibilitychange", onVisibility)
      canvas.removeEventListener("webglcontextlost", onContextLost)
      canvas.removeEventListener("webglcontextrestored", onContextRestore)
      for (const geometry of [shell, strapGeometry, logoSurface, largeSurface, buttonGeometry, floor]) {
        geometry.dispose()
      }
      for (const material of [printMaterial, panelMaterial, lidMaterial, seamMaterial, darkerMaterial, buttonMaterial, screwMaterial, shadowMaterial, markingsMaterial]) {
        material.dispose()
      }
      for (const part of rearParts) part.geometry.dispose()
      for (const band of bands) {
        band.body.material.dispose()
        band.strap.material.dispose()
        band.glow.material.dispose()
        band.crowd?.material.dispose()
        band.crowd?.geometry.dispose()
      }
      for (const texture of [...printTextures, artworkTexture, halo, markingsTexture]) texture.dispose()
      renderer.dispose()
    },
  }
}
