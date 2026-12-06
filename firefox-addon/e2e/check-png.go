package main

import (
	"fmt"
	"image/png"
	"os"
	"strconv"
	"strings"
)

func main() {
	if len(os.Args) != 2 && len(os.Args) != 3 && len(os.Args) != 5 {
		fmt.Fprintln(os.Stderr, "usage: check-png <file.png> [expected-corner-rrggbb [expected-width expected-height]]")
		os.Exit(2)
	}
	file, err := os.Open(os.Args[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer file.Close()
	image, err := png.Decode(file)
	if err != nil {
		fmt.Fprintf(os.Stderr, "PNG decode failed: %v\n", err)
		os.Exit(1)
	}
	bounds := image.Bounds()
	if len(os.Args) == 5 {
		width, widthErr := strconv.Atoi(os.Args[3])
		height, heightErr := strconv.Atoi(os.Args[4])
		if widthErr != nil || heightErr != nil {
			fmt.Fprintln(os.Stderr, "expected width and height must be integers")
			os.Exit(2)
		}
		if bounds.Dx() != width || bounds.Dy() != height {
			fmt.Fprintf(os.Stderr, "PNG dimensions were %dx%d, want %dx%d\n", bounds.Dx(), bounds.Dy(), width, height)
			os.Exit(1)
		}
	}
	firstR, firstG, firstB, firstA := image.At(bounds.Min.X, bounds.Min.Y).RGBA()
	if len(os.Args) == 3 {
		expected, err := strconv.ParseUint(strings.TrimPrefix(os.Args[2], "#"), 16, 24)
		if err != nil {
			fmt.Fprintf(os.Stderr, "invalid expected corner color %q: %v\n", os.Args[2], err)
			os.Exit(2)
		}
		expectedR := uint32((expected>>16)&0xff) * 257
		expectedG := uint32((expected>>8)&0xff) * 257
		expectedB := uint32(expected&0xff) * 257
		if firstR != expectedR || firstG != expectedG || firstB != expectedB || firstA != 65535 {
			fmt.Fprintf(os.Stderr, "PNG corner was #%02x%02x%02x (alpha %#x), want #%06x opaque\n", firstR>>8, firstG>>8, firstB>>8, firstA, expected)
			os.Exit(1)
		}
	}
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := image.At(x, y).RGBA()
			if r != firstR || g != firstG || b != firstB || a != firstA {
				if len(os.Args) == 3 {
					fmt.Printf("valid nonblank PNG: %dx%d; corner #%02x%02x%02x matches expected fixture\n", bounds.Dx(), bounds.Dy(), firstR>>8, firstG>>8, firstB>>8)
				} else {
					fmt.Printf("valid nonblank PNG: %dx%d\n", bounds.Dx(), bounds.Dy())
				}
				return
			}
		}
	}
	fmt.Fprintln(os.Stderr, "PNG decoded but every pixel is identical")
	os.Exit(1)
}
