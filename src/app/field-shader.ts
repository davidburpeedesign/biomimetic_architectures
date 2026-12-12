import * as THREE from 'three';

/**
 * Raymarching through the sparse distance field, uploaded densely as a 3D texture of bytes
 * (0 = −1 inside, 255 = +1 outside). Three looks share one shader:
 *   surface  sphere-trace to the zero level and shade it, coloured by the nearest strut;
 *   volume   integrate the field front to back, coloured by the data ramp from −1 to 1;
 *   slice    the surface below a cutting height, and the field itself on the cut, ramp-coloured.
 */
export function fieldShader(): THREE.ShaderMaterialParameters {
  return {
    glslVersion: THREE.GLSL3,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: true,
    uniforms: {
      field: { value: null },
      info: { value: null },
      dims: { value: new THREE.Vector3(1, 1, 1) },
      origin: { value: new THREE.Vector3() },
      voxel: { value: 1 },
      band: { value: 1 },
      mode: { value: 0 },
      slicing: { value: false },
      zCut: { value: 1e6 },
      marks: { value: true },
      viewProj: { value: new THREE.Matrix4() },
      ramp: { value: Array.from({ length: 9 }, () => new THREE.Vector3()) },
      paper: { value: new THREE.Vector3(1, 1, 1) },
      accent: { value: new THREE.Vector3(1, 0.5, 0.5) },
    },
    vertexShader: /* glsl */ `
      out vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      precision highp sampler3D;
      in vec3 vWorld;
      out vec4 outColor;
      uniform sampler3D field;
      uniform sampler3D info;
      uniform vec3 dims, origin;
      uniform float voxel, band, zCut;
      uniform int mode;
      uniform bool slicing, marks;
      uniform vec3 ramp[9];
      uniform vec3 paper, accent;
      uniform mat4 viewProj;

      vec3 uvw(vec3 p) { return ((p - origin) / voxel + 0.5) / dims; }
      /** Normalised field value, −1…1. */
      float sdf(vec3 p) { return texture(field, uvw(p)).r * 2.0 - 1.0; }
      vec4 infoAt(vec3 p) { return texture(info, uvw(p)); }
      vec3 rampAt(float v) {
        float x = clamp(v * 0.5 + 0.5, 0.0, 1.0) * 8.0;
        int i = min(int(floor(x)), 7);
        return mix(ramp[i], ramp[i + 1], x - float(i));
      }
      vec3 normalAt(vec3 p) {
        float e = voxel;
        return normalize(vec3(sdf(p + vec3(e, 0, 0)) - sdf(p - vec3(e, 0, 0)),
                              sdf(p + vec3(0, e, 0)) - sdf(p - vec3(0, e, 0)),
                              sdf(p + vec3(0, 0, e)) - sdf(p - vec3(0, 0, e))) + 1e-6);
      }
      float depthOf(vec3 p) {
        vec4 c = viewProj * vec4(p, 1.0);
        return c.z / c.w * 0.5 + 0.5;
      }

      void main() {
        vec3 ro = cameraPosition, rd = normalize(vWorld - cameraPosition);
        vec3 lo = origin - 0.5 * voxel, hi = origin + (dims - 0.5) * voxel;
        vec3 inv = 1.0 / rd;
        vec3 ta = (lo - ro) * inv, tb = (hi - ro) * inv;
        vec3 tmin = min(ta, tb), tmax = max(ta, tb);
        float t0 = max(max(max(tmin.x, tmin.y), tmin.z), 0.0);
        float t1 = min(min(tmax.x, tmax.y), tmax.z);
        if (t0 >= t1) discard;

        // The cut: from above, show the field on the cutting plane where the band reaches it.
        vec4 cut = vec4(0.0);
        if (slicing) {
          float tc = abs(rd.z) > 1e-6 ? (zCut - ro.z) / rd.z : -1.0;
          if (ro.z > zCut && tc > t0 && tc < t1) {
            vec3 p = ro + rd * tc;
            float v = sdf(p);
            if (v < 0.995) {
              float d = abs(v) * band;
              vec3 c = rampAt(v);
              // The printed perimeter as a paper hairline; overhanging perimeter as the indicator.
              float line = 1.0 - smoothstep(0.25 * voxel, 0.6 * voxel, d);
              bool over = marks && infoAt(p - normalAt(p) * 0.5 * voxel).a > 0.5 && d < voxel;
              c = mix(c, over ? accent : paper, line);
              gl_FragDepth = depthOf(p);
              outColor = vec4(c, 1.0);
              return;
            }
          }
          if (rd.z > 0.0) t1 = min(t1, (zCut - ro.z) / rd.z);
          else if (rd.z < 0.0) t0 = max(t0, (zCut - ro.z) / rd.z);
          else if (ro.z > zCut) discard;
          if (t0 >= t1) discard;
        }

        if (mode == 1) {
          // Volume: every sample inside the band contributes its ramp colour.
          float step = 0.75 * voxel;
          vec3 acc = vec3(0.0);
          float a = 0.0;
          float firstT = -1.0;
          for (int i = 0; i < 1600; i++) {
            float t = t0 + (float(i) + 0.5) * step;
            if (t > t1 || a > 0.98) break;
            float v = sdf(ro + rd * t);
            if (v > 0.995) continue;
            // Inside builds up quickly; the outer half of the band stays a faint halo so the core reads.
            float k = v < 0.0 ? 0.45 : 0.035 * (1.0 - v) * (1.0 - v);
            if (firstT < 0.0) firstT = t;
            acc += (1.0 - a) * k * rampAt(v);
            a += (1.0 - a) * k;
          }
          if (a < 0.01) discard;
          gl_FragDepth = depthOf(ro + rd * firstT);
          // Display gain only: the ramp's middle stops are dark by design, and thin struts live near them.
          outColor = vec4(min(acc * 1.9, vec3(a)), a);
          return;
        }

        // Surface: sphere-trace the zero level. Outside the band the field reads +1, which still
        // means at least one band away, so that is a safe step.
        float t = t0;
        bool hit = false;
        for (int i = 0; i < 700; i++) {
          if (t > t1) break;
          float d = sdf(ro + rd * t) * band;
          if (d < 0.0) { hit = true; break; }
          t += max(d * 0.9, 0.3 * voxel);
        }
        if (!hit) discard;
        // Refine between the last outside sample and the hit.
        float a = max(t0, t - 0.6 * voxel), b = t;
        for (int i = 0; i < 6; i++) {
          float m = 0.5 * (a + b);
          if (sdf(ro + rd * m) < 0.0) b = m; else a = m;
        }
        vec3 p = ro + rd * b;
        bool capped = slicing && b - t0 < 0.5 * voxel && abs(p.z - zCut) < voxel;
        vec3 n = capped ? vec3(0.0, 0.0, 1.0) : normalAt(p);
        vec4 inf = infoAt(p - n * 0.5 * voxel);
        vec3 base = inf.rgb;
        if (dot(base, base) < 1e-4) base = paper;
        if (marks && inf.a > 0.5) base = ramp[8];
        vec3 key = normalize(vec3(0.35, -0.5, 0.8)), fill = normalize(vec3(-0.6, 0.4, 0.2));
        float light = 0.38 + 0.62 * max(dot(n, key), 0.0) + 0.22 * max(dot(n, fill), 0.0);
        // A little rim from the view keeps thin blades legible against the ground.
        light += 0.12 * pow(1.0 - abs(dot(n, -rd)), 2.0);
        gl_FragDepth = depthOf(p);
        outColor = vec4(base * light, 1.0);
      }`,
  };
}
