package main

// clipRunFind opens a call that takes a layer about to be copied, and leaves the
// layers clipped to it in __clipRun. __clipRun.keep(copy) then clips them to the
// copy: Photoshop lets go of them when a copy lands in between, and an
// adjustment among them would change everything below.
const clipRunFind = `var __clipRun = (function (layer) {
      var run = [];
      var siblings = layer.parent.layers;
      for (var i = 0; i < siblings.length; i++) {
        if (siblings[i].id !== layer.id) continue;
        for (var j = i - 1; j >= 0 && siblings[j].grouped; j--) run.push(siblings[j]);
        break;
      }
      return {
        keep: function (copy) {
          if (layer.grouped && !copy.grouped) copy.grouped = true;
          for (var k = 0; k < run.length; k++) if (!run[k].grouped) run[k].grouped = true;
        }
      };
    })`
