import { PRINTS } from "./braceled-preview-options"

const WIDTH = 768
const HEIGHT = 288

let wirkungLogo: Promise<HTMLCanvasElement | null> | undefined

function loadWirkungLogo() {
  if (!wirkungLogo) {
    wirkungLogo = new Promise((resolve) => {
      const source = new Image()
      source.onerror = () => resolve(null)
      source.onload = () => {
        const artwork = document.createElement("canvas")
        artwork.width = 932
        artwork.height = 112
        const ctx = artwork.getContext("2d")
        if (!ctx) return resolve(null)
        ctx.drawImage(source, 41, 465, artwork.width, artwork.height, 0, 0, artwork.width, artwork.height)
        const image = ctx.getImageData(0, 0, artwork.width, artwork.height)
        const data = image.data
        // Remove the white photo matte while preserving the uploaded orange and gray artwork.
        for (let i = 0; i < data.length; i += 4) {
          const [red, green, blue] = [data[i], data[i + 1], data[i + 2]]
          const floor = red - blue > 8 ? 0 : 140
          const alpha = Math.min(1, (255 - Math.min(red, green, blue)) / (255 - floor))
          data[i + 3] = alpha >= 0.045 ? Math.round(alpha * 255) : 0
          if (!data[i + 3]) continue
          for (let channel = 0; channel < 3; channel++) {
            data[i + channel] = 255 + (data[i + channel] - 255) / alpha
          }
        }
        ctx.putImageData(image, 0, 0)
        resolve(artwork)
      }
      source.src = "/images/landing/wirkung-digital-wordmark.png"
    })
  }
  return wirkungLogo
}

export async function paintPrint(canvas: HTMLCanvasElement, index: number, swatch = false) {
  const print = PRINTS[index]
  const context = canvas.getContext("2d")
  if (!context) return
  const ctx = context
  const wordmark = print.artwork === "wirkung" ? await loadWirkungLogo() : null
  const scale = Math.min(canvas.width / WIDTH, canvas.height / HEIGHT)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.save()
  ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2)
  ctx.textBaseline = "middle"
  ctx.textAlign = "center"
  if (print.paper) {
    if (swatch) {
      ctx.beginPath()
      ctx.roundRect(-380, -140, 760, 280, 48)
      ctx.clip()
    }
    ctx.fillStyle = print.paper
    ctx.fillRect(-384, -144, WIDTH, HEIGHT)
  }

  function type(text: string, x: number, y: number, max: number, font: string, color: string) {
    ctx.font = font
    ctx.fillStyle = color
    ctx.fillText(text, x, y, max)
  }

  function line(points: [number, number][], ink: string, weight = 5) {
    ctx.beginPath()
    ctx.moveTo(...points[0])
    for (const point of points.slice(1)) ctx.lineTo(...point)
    ctx.strokeStyle = ink
    ctx.lineWidth = weight
    ctx.lineJoin = "round"
    ctx.lineCap = "round"
    ctx.stroke()
  }

  switch (print.artwork) {
    case "wildrun": {
      for (let i = 0; i < 7; i++) {
        line([[-412, -92 + i * 28], [-275, -15 + i * 20], [-115, -140 + i * 26],
          [12, -61 + i * 24], [192, -156 + i * 27], [394, -93 + i * 32]], i % 2 ? "#a0bf31" : "#637318", 4)
      }
      ctx.fillStyle = "#171d0c"
      ctx.beginPath()
      ctx.roundRect(-279, -73, 558, 146, 20)
      ctx.fill()
      ctx.save()
      ctx.transform(1, 0, -0.23, 1, 0, 0)
      type("WildRUN", 0, -13, 518, "900 116px Arial Black, Arial, sans-serif", "#e0ff4d")
      ctx.restore()
      ctx.fillStyle = "#def54a"
      ctx.fillRect(-85, 68, 170, 38)
      type("2027", 0, 88, 100, "900 30px Arial, sans-serif", "#1b210b")
      break
    }
    case "fest": {
      for (let i = -6; i <= 6; i++) {
        line([[i * 49, 149], [i * 85 - 55, -145]], i % 2 ? "#783cc9" : "#a153e1", 10)
      }
      ctx.fillStyle = "#291149"
      ctx.beginPath()
      ctx.ellipse(0, 0, 289, 111, -0.08, 0, Math.PI * 2)
      ctx.fill()
      ctx.save()
      ctx.rotate(-0.08)
      type("THE", -191, -43, 113, "900 45px Arial, sans-serif", "#ff9555")
      type("FEST", 0, 14, 410, "900 137px Impact, Arial Black, sans-serif", "#ffe9cf")
      type("’27", 201, 48, 112, "900 59px Arial, sans-serif", "#ff9555")
      ctx.restore()
      break
    }
    case "tla": {
      ctx.save()
      ctx.translate(-141, -2)
      ctx.rotate(-0.04)
      type("TLA", 62, -18, 310, "900 117px Arial Black, Arial, sans-serif", "#191532")
      type("FESTIVAL", 74, 67, 283, "700 42px Arial, sans-serif", "#191532")
      line([[229, 41], [267, -45], [300, 41], [319, 3], [344, 41]], "#005571", 13)
      ctx.restore()
      break
    }
    case "brush": {
      ctx.fillStyle = "#263c2d"
      ctx.beginPath()
      ctx.roundRect(-314, -48, 97, 96, 29)
      ctx.fill()
      for (let i = 0; i < 3; i++) {
        const x = -290 + i * 19
        line([[x, 19], [x + 20, -19]], "#eaf4d9", 8)
      }
      type("BrushPrinter.com", 61, 0, 526, "900 73px Arial, sans-serif", "#1b3023")
      break
    }
    case "wirkung": {
      if (wordmark) {
        const width = 719
        const height = width * wordmark.height / wordmark.width
        ctx.drawImage(wordmark, -width / 2, -height / 2, width, height)
      }
      break
    }
    case "night": {
      ctx.fillStyle = "#091f39"
      ctx.beginPath()
      ctx.roundRect(-327, -101, 654, 202, 37)
      ctx.fill()
      line([[-300, 70], [-255, 70], [-255, 9], [-231, 9], [-231, 42], [-206, 42],
        [-206, -32], [-185, -32], [-185, -55], [-173, -78], [-162, -55], [-162, -32],
        [-141, -32], [-141, 68], [291, 68]], "#3ac4ee", 7)
      line([[-300, 84], [-276, 84], [-232, 54], [-219, 84], [286, 84]], "#84eb96", 3)
      type("NIGHT RUN", 77, -24, 436, "italic 900 79px Arial Black, Arial, sans-serif", "#e9fffc")
      type("F R A N K F U R T", 80, 40, 345, "900 35px Arial, sans-serif", "#8fffac")
      break
    }
    case "event": {
      ctx.save()
      ctx.rotate(-0.06)
      type("Dein", -105, -28, 220, "italic 700 85px Georgia, serif", "#4a2345")
      type("EVENT", 22, 45, 376, "900 96px Arial Black, Arial, sans-serif", "#301631")
      const star = (x: number, y: number, size: number) => {
        line([[x - size, y], [x + size, y]], "#682f4f", 7)
        line([[x, y - size], [x, y + size]], "#682f4f", 7)
      }
      star(212, -34, 27)
      star(268, -64, 13)
      star(-242, 46, 16)
      ctx.restore()
      break
    }
    case "after": {
      for (let i = 0; i < 7; i++) {
        ctx.beginPath()
        ctx.ellipse(8, 0, 184 + i * 20, 27 + i * 8, -0.22, 0, Math.PI * 2)
        ctx.strokeStyle = i % 2 ? "#ff6857" : "#b44385"
        ctx.lineWidth = 5
        ctx.stroke()
      }
      ctx.fillStyle = "#381733"
      ctx.beginPath()
      ctx.roundRect(-208, -103, 416, 206, 67)
      ctx.fill()
      type("AFTER", 0, -50, 371, "italic 900 85px Arial Black, Arial, sans-serif", "#ff946f")
      type("HOURS", 0, 42, 367, "900 96px Arial Black, Arial, sans-serif", "#fff1cf")
      break
    }
  }

  ctx.restore()
}
