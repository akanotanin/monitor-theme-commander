import { test } from "node:test"
import assert from "node:assert/strict"
import { cityOf, normalizeName, cityCountOf } from "./geocode.ts"
import { placeNodes } from "./projection.ts"

test("normalizeName: 去空格/中点/连字符，只留可匹配的字符", () => {
  assert.equal(normalizeName("东京 · 软银"), "东京软银")
  assert.equal(normalizeName("San Jose"), "sanjose")
  assert.equal(normalizeName("Los-Angeles"), "losangeles")
  assert.equal(normalizeName("  V.PS  Tokyo  "), "vpstokyo")
})

test("cityOf: 中文城市名直接从「城市 · 机房」里认出来", () => {
  const tokyo = cityOf("东京 · 软银", "JP")
  assert.ok(tokyo)
  assert.equal(tokyo.lat, 35.6895)
  assert.equal(tokyo.lon, 139.6917)

  const sj = cityOf("圣何塞 · 高峰", "US")
  assert.ok(sj)
  assert.equal(sj.lat, 37.3382)
})

test("cityOf: 英文城市名按词边界认，国家码不符则否决", () => {
  const jose = cityOf("Kirino San Jose", "US")
  assert.ok(jose)
  assert.equal(jose.lat, 37.3382)

  // Paris 在 US 也有同名小镇，国家码不符必须否决，否则会画到法国去。
  assert.equal(cityOf("Paris Backup", "US"), null)
  assert.ok(cityOf("Paris Backup", "FR"))
})

test("cityOf: 认不出的名字返回 null（回退国家中心点）", () => {
  assert.equal(cityOf("家里的 NAS", "CN"), null)
  assert.equal(cityOf("", "US"), null)
  assert.equal(cityOf("node-17", "US"), null)
})

test("cityCountOf: 词典覆盖的国家数可查询", () => {
  assert.ok(cityCountOf("US") >= 10)
  assert.ok(cityCountOf("JP") >= 2)
  assert.equal(cityCountOf("AQ"), 0)
})

test("placeNodes: 认得城市的落到该城市，不是国家中心点", () => {
  const size = { w: 1440, h: 900 }
  const view = { scale: 1, tx: 220, ty: 0 }
  const { placed, unplotted } = placeNodes(
    [
      { id: 1, country: "US", name: "Kirino San Jose" },
      { id: 2, country: "US", name: "RackNerd Ashburn" },
      { id: 3, country: "JP", name: "东京 · 软银" },
      { id: 4, country: "CN", name: "家里的 NAS" },
    ],
    size,
    view,
  )
  assert.equal(unplotted.length, 0)

  const jose = placed.get(1)
  const ashburn = placed.get(2)
  assert.ok(jose && ashburn)
  // 圣何塞在美西、阿什本在美东：前者必须明显偏左。
  assert.ok(jose.x < ashburn.x, `圣何塞(${jose.x}) 应在美国东岸(${ashburn.x}) 左侧`)

  // 认不出城市的家用 NAS 仍要落在国家中心点附近（不能消失）。
  assert.ok(placed.get(4))
})

test("placeNodes: 同一城市多台沿竖向摞列，不共点也不散成一圈", () => {
  const size = { w: 1440, h: 900 }
  const view = { scale: 1, tx: 220, ty: 0 }
  const { placed } = placeNodes(
    [
      { id: 11, country: "KR", name: "首尔" },
      { id: 12, country: "KR", name: "首尔 2" },
      { id: 13, country: "KR", name: "首尔 3" },
    ],
    size,
    view,
  )
  const points = [11, 12, 13].map((id) => placed.get(id)!)
  // 同一 x（竖向摞列），y 递增且间距一致。
  assert.equal(points[0].x, points[1].x)
  assert.equal(points[1].x, points[2].x)
  assert.ok(points[0].y < points[1].y && points[1].y < points[2].y)
})

test("placeNodes: 共用同一张图（输入顺序无关）", () => {
  const size = { w: 1440, h: 900 }
  const view = { scale: 1, tx: 220, ty: 0 }
  const nodes = [
    { id: 21, country: "SG", name: "新加坡" },
    { id: 22, country: "SG", name: "新加坡 2" },
    { id: 23, country: "HK", name: "香港 · CMI" },
  ]
  const a = placeNodes(nodes, size, view).placed
  const b = placeNodes([...nodes].reverse(), size, view).placed
  for (const id of [21, 22, 23]) {
    assert.equal(a.get(id)!.x, b.get(id)!.x)
    assert.equal(a.get(id)!.y, b.get(id)!.y)
  }
})
