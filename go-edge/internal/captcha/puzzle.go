// Package captcha implements server-side slider puzzle challenge rendering and
// one-time Redis verification compatible with backend/app/api/v1/endpoints/captcha.py.
package captcha

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"math/big"

	xdraw "golang.org/x/image/draw"
)

const (
	Width        = 320
	Height       = 180
	PieceSize    = 42
	CornerRadius = 6
	BorderWidth  = 2
	JPEGQuality  = 82
)

// RenderPuzzle draws a 320x180 JPEG background with a darkened rounded cutout at
// (gapX, gapY) and a matching 42x42 transparent rounded PNG puzzle piece.
func RenderPuzzle(rawBytes []byte, gapX, gapY int) (string, string, error) {
	base := decodeOrFallback(rawBytes)
	mask := roundedMask(PieceSize, CornerRadius)
	border := roundedBorder(PieceSize, CornerRadius, BorderWidth)

	// 1. Build 42x42 rounded PNG piece with white highlight outline.
	piece := image.NewNRGBA(image.Rect(0, 0, PieceSize, PieceSize))
	for y := 0; y < PieceSize; y++ {
		for x := 0; x < PieceSize; x++ {
			a := mask[y*PieceSize+x]
			if a == 0 {
				continue
			}
			src := base.RGBAAt(gapX+x, gapY+y)
			if border[y*PieceSize+x] {
				src = blendRGBA(src, color.NRGBA{R: 255, G: 255, B: 255, A: 220})
			}
			piece.SetNRGBA(x, y, color.NRGBA{R: src.R, G: src.G, B: src.B, A: a})
		}
	}

	// 2. Clone background and overlay darkened cutout + light outline at (gapX, gapY).
	bg := image.NewRGBA(base.Bounds())
	draw.Draw(bg, bg.Bounds(), base, base.Bounds().Min, draw.Src)
	for y := 0; y < PieceSize; y++ {
		for x := 0; x < PieceSize; x++ {
			if mask[y*PieceSize+x] == 0 {
				continue
			}
			dst := bg.RGBAAt(gapX+x, gapY+y)
			dst = blendRGBA(dst, color.NRGBA{R: 0, G: 0, B: 0, A: 150})
			if border[y*PieceSize+x] {
				dst = blendRGBA(dst, color.NRGBA{R: 255, G: 255, B: 255, A: 190})
			}
			bg.SetRGBA(gapX+x, gapY+y, dst)
		}
	}

	var bgBuf bytes.Buffer
	if err := jpeg.Encode(&bgBuf, bg, &jpeg.Options{Quality: JPEGQuality}); err != nil {
		return "", "", err
	}
	var pieceBuf bytes.Buffer
	if err := png.Encode(&pieceBuf, piece); err != nil {
		return "", "", err
	}

	bgURI := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(bgBuf.Bytes())
	pieceURI := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pieceBuf.Bytes())
	return bgURI, pieceURI, nil
}

func decodeOrFallback(rawBytes []byte) *image.RGBA {
	if len(rawBytes) > 0 {
		if src, _, err := image.Decode(bytes.NewReader(rawBytes)); err == nil {
			dst := image.NewRGBA(image.Rect(0, 0, Width, Height))
			xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Over, nil)
			return dst
		}
	}
	return generateFallbackBG(Width, Height)
}

func generateFallbackBG(width, height int) *image.RGBA {
	palettes := [][2][3]uint8{
		{{72, 85, 165}, {148, 112, 210}},
		{{48, 128, 148}, {112, 185, 168}},
		{{158, 92, 128}, {222, 148, 116}},
		{{64, 108, 164}, {116, 172, 218}},
	}
	pair := palettes[randBelow(len(palettes))]
	c1, c2 := pair[0], pair[1]

	img := image.NewRGBA(image.Rect(0, 0, width, height))
	maxX := float64(max(1, width-1))
	maxY := float64(max(1, height-1))
	for y := 0; y < height; y++ {
		ty := float64(y) / maxY
		for x := 0; x < width; x++ {
			tx := float64(x) / maxX
			t := 0.6*tx + 0.4*ty
			r := uint8(float64(c1[0]) + float64(int(c2[0])-int(c1[0]))*t)
			g := uint8(float64(c1[1]) + float64(int(c2[1])-int(c1[1]))*t)
			b := uint8(float64(c1[2]) + float64(int(c2[2])-int(c1[2]))*t)
			img.SetRGBA(x, y, color.RGBA{R: r, G: g, B: b, A: 255})
		}
	}

	// Overlay 7 soft translucent white circles matching the Python fallback aesthetic.
	for i := 0; i < 7; i++ {
		cx := randBelow(width)
		cy := randBelow(height)
		rad := randBelow(45) + 20
		alpha := uint8(randBelow(35) + 20)
		rad2 := rad * rad
		minY, maxYY := max(0, cy-rad), min(height-1, cy+rad)
		minX, maxXX := max(0, cx-rad), min(width-1, cx+rad)
		overlay := color.NRGBA{R: 255, G: 255, B: 255, A: alpha}
		for y := minY; y <= maxYY; y++ {
			dy := y - cy
			for x := minX; x <= maxXX; x++ {
				dx := x - cx
				if dx*dx+dy*dy <= rad2 {
					img.SetRGBA(x, y, blendRGBA(img.RGBAAt(x, y), overlay))
				}
			}
		}
	}
	return img
}

func insideRoundedRect(x, y, size, radius int) bool {
	if x < 0 || y < 0 || x >= size || y >= size {
		return false
	}
	r := float64(radius)
	px, py := float64(x)+0.5, float64(y)+0.5
	s := float64(size)
	var cx, cy float64
	switch {
	case px < r && py < r:
		cx, cy = r, r
	case px > s-r && py < r:
		cx, cy = s-r, r
	case px < r && py > s-r:
		cx, cy = r, s-r
	case px > s-r && py > s-r:
		cx, cy = s-r, s-r
	default:
		return true
	}
	dx, dy := px-cx, py-cy
	return math.Hypot(dx, dy) <= r
}

func roundedMask(size, radius int) []uint8 {
	mask := make([]uint8, size*size)
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			if insideRoundedRect(x, y, size, radius) {
				mask[y*size+x] = 255
			}
		}
	}
	return mask
}

func roundedBorder(size, radius, width int) []bool {
	border := make([]bool, size*size)
	innerSize := size - 2*width
	innerRadius := max(1, radius-width)
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			if !insideRoundedRect(x, y, size, radius) {
				continue
			}
			if !insideRoundedRect(x-width, y-width, innerSize, innerRadius) {
				border[y*size+x] = true
			}
		}
	}
	return border
}

func blendRGBA(dst color.RGBA, src color.NRGBA) color.RGBA {
	a := uint32(src.A)
	inv := 255 - a
	return color.RGBA{
		R: uint8((uint32(src.R)*a + uint32(dst.R)*inv + 127) / 255),
		G: uint8((uint32(src.G)*a + uint32(dst.G)*inv + 127) / 255),
		B: uint8((uint32(src.B)*a + uint32(dst.B)*inv + 127) / 255),
		A: 255,
	}
}

func randBelow(n int) int {
	if n <= 1 {
		return 0
	}
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0
	}
	return int(v.Int64())
}
