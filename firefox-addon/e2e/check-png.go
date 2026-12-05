package main

import (
	"fmt"
	"image/png"
	"os"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: check-png <file.png>")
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
	firstR, firstG, firstB, firstA := image.At(bounds.Min.X, bounds.Min.Y).RGBA()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := image.At(x, y).RGBA()
			if r != firstR || g != firstG || b != firstB || a != firstA {
				fmt.Printf("valid nonblank PNG: %dx%d\n", bounds.Dx(), bounds.Dy())
				return
			}
		}
	}
	fmt.Fprintln(os.Stderr, "PNG decoded but every pixel is identical")
	os.Exit(1)
}
