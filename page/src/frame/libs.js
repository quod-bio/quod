// The curated libraries a graph is given (SPEC 4.2). Bundled to dist/page/quod-libs.js, which the host
// inlines into every graph iframe: a graph can load nothing itself.
import * as Plot from "@observablehq/plot";
import * as d3 from "d3";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

globalThis.QuodLibs = { Plot, d3, THREE, OrbitControls, RoomEnvironment };
