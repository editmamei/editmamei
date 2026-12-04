package main

import (
	"strings"
	"testing"
)

func TestExportPdfPipeline(t *testing.T) {
	js, ok, err := buildDocuments("exportPdfPipeline", map[string]any{
		"outputPath": "C:/out/poster.pdf", "jpegQuality": 10.0, "ppi": 300.0,
	})
	if err != nil || !ok {
		t.Fatalf("build: ok=%v err=%v", ok, err)
	}
	for _, want := range []string{
		"new PDFSaveOptions()",
		"opts.jpegQuality = 10;",
		"opts.encoding = PDFEncoding.JPEG;",
		"dup.resizeImage(null, null, 300, ResampleMethod.NONE);",
		"app.displayDialogs = DialogModes.NO;",
		`new File("C:/out/poster.pdf")`,
		"dup.flatten();",
	} {
		if !strings.Contains(js, want) {
			t.Errorf("missing %q", want)
		}
	}
	if strings.Contains(js, "%!") {
		t.Errorf("unfilled format verb in output")
	}
	// The failure path restores the dialog mode and closes the duplicate.
	at := strings.Index(js, "} catch (err) {")
	if at < 0 {
		t.Fatal("no catch block")
	}
	catch := js[at:]
	for _, want := range []string{"app.displayDialogs = dialogs;", "dup.close(SaveOptions.DONOTSAVECHANGES)", "throw err;"} {
		if !strings.Contains(catch, want) {
			t.Errorf("catch block is missing %q", want)
		}
	}
	if !strings.Contains(js, "if (saveFile.exists) saveFile.remove();") {
		t.Errorf("an old file is not removed first, so the existence check could pass on it")
	}
}

func TestExportPdfPipelineDefaults(t *testing.T) {
	js, ok, err := buildDocuments("exportPdfPipeline", map[string]any{"outputPath": "C:/a.pdf"})
	if err != nil || !ok {
		t.Fatalf("build: ok=%v err=%v", ok, err)
	}
	if !strings.Contains(js, "opts.jpegQuality = 11;") {
		t.Errorf("default jpeg quality is not 11")
	}
	if strings.Contains(js, "ResampleMethod.NONE") {
		t.Errorf("no ppi asked for, but the resolution is set")
	}
}

func TestExportPpiOnJpegAndPng(t *testing.T) {
	for _, name := range []string{"exportJpegPipeline", "exportPngPipeline"} {
		js, _, err := buildDocuments(name, map[string]any{"outputPath": "C:/a", "ppi": 240.0, "longEdgePx": 2048.0})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		resize := strings.Index(js, "BICUBICSHARPER")
		ppi := strings.Index(js, "dup.resizeImage(null, null, 240, ResampleMethod.NONE);")
		if ppi < 0 {
			t.Errorf("%s: no ppi step", name)
		} else if resize < 0 || ppi < resize {
			t.Errorf("%s: the ppi step must follow the long-edge resize", name)
		}
		plain, _, _ := buildDocuments(name, map[string]any{"outputPath": "C:/a"})
		if strings.Contains(plain, "ResampleMethod.NONE") {
			t.Errorf("%s: ppi step without a ppi", name)
		}
	}
}

func TestPpiBlockIgnoresNonPositive(t *testing.T) {
	if ppiBlock(0, true) != "" || ppiBlock(-5, true) != "" || ppiBlock(300, false) != "" {
		t.Fatal("ppiBlock must be empty without a positive ppi")
	}
}
