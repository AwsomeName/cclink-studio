---
cclink: work/1
id: 903ab396-9360-45d3-9141-b5958f0fdbf5
title: 采购评估
status: draft
mode: custom
resources: []
custom:
  input:
    mode:
      id: 5ea1cf21-93e8-499b-a9d4-447a854a1bef
      version: 1
      rules:
        name: 供应商比选
        kind: quote
        output: 结论
        instructions: ""
        group: true
        priority: price
        price: 100
        days: 12
        fields:
          - name: 建议
            required: true
    rows:
      - name: 样机
        category: 问题
        price: 1
        days: 1
    source: 粘贴
    request: ""
  progress:
    price: 100
    days: 12
    empty: ""
    items:
      - picked: true
        notes:
          - 复测
        recheck: false
        auto: false
requirements: []
on_finish: confirm-then-commit
created: 2026-11-30T16:20:00+09:00
---

## 要做什么

结论

## 记录

<!-- 以下由 Studio 追加，请勿手改 -->
- 2026-11-30 16:20 新建
