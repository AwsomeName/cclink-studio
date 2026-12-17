import { describe, expect, it } from 'vitest'
import { dietLedger, parseDiaryRows } from '../space-views/diary-ledger'
import { parseDiet } from '../space-views/diary-diet'

describe('parseDiet', () => {
  it('parses a typical daily diet line with categories and eatenOut', () => {
    expect(parseDiet('早鸡蛋牛奶，午外卖，晚炒娃娃菜；柚子半个')).toEqual({
      fruits: ['柚子'],
      vegetables: ['娃娃菜'],
      proteins: ['鸡蛋', '牛奶'],
      eatenOut: true,
    })
  })

  it('normalizes synonyms and accepts generic 水果 and 青菜/蔬菜', () => {
    expect(parseDiet('西红柿炒鸡蛋，土豆炖牛肉；蜜柚、红心柚、砂糖橘、桔子')).toEqual({
      fruits: ['柚子', '橘子'],
      vegetables: ['番茄', '土豆'],
      proteins: ['鸡蛋', '牛肉'],
      eatenOut: false,
    })
    expect(parseDiet('马铃薯丝、蜜桔、红富士')).toEqual({
      fruits: ['橘子', '苹果'],
      vegetables: ['土豆'],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('中午吃了点水果和蔬菜，晚上炒青菜')).toEqual({
      fruits: ['水果'],
      vegetables: ['青菜'],
      proteins: [],
      eatenOut: false,
    })
  })

  it('matches longest words first without double-counting inner characters', () => {
    expect(parseDiet('菠萝蜜几瓣')).toEqual({
      fruits: ['菠萝蜜'],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('圣女果和小番茄')).toEqual({
      fruits: ['圣女果'],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('晚饭清炒大白菜')).toEqual({
      fruits: [],
      vegetables: ['大白菜'],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('早饭牛油果吐司')).toEqual({
      fruits: ['牛油果'],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('豆腐、鸡蛋、牛奶、鸡胸肉')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: ['豆腐', '鸡蛋', '牛奶', '鸡胸肉'],
      eatenOut: false,
    })
  })

  it('skips non-target compounds and recognizes generic 肉, chicken dishes, and 蛋', () => {
    expect(parseDiet('核桃、桃酥、杏仁、枣糕、蛋糕、鸡蛋糕、果肉、肉桂、肉松')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('下午茶蛋挞和蛋卷')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('青椒炒肉')).toEqual({
      fruits: [],
      vegetables: ['青椒'],
      proteins: ['肉'],
      eatenOut: false,
    })
    expect(parseDiet('晚上吃肉')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: ['肉'],
      eatenOut: false,
    })
    expect(parseDiet('牛肉、鸡胸肉、红烧肉')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: ['牛肉', '鸡胸肉', '猪肉'],
      eatenOut: false,
    })
    for (const dish of ['大盘鸡', '炸鸡', '烤鸡', '鸡汤', '烧鸡']) {
      expect(parseDiet(dish).proteins).toEqual(['鸡肉'])
    }
    expect(parseDiet('番茄炒蛋')).toEqual({
      fruits: [],
      vegetables: ['番茄'],
      proteins: ['鸡蛋'],
      eatenOut: false,
    })
    for (const phrase of ['炒蛋', '加个蛋', '两个蛋', '蛋炒饭']) {
      expect(parseDiet(phrase).proteins).toEqual(['鸡蛋'])
    }
  })

  it('excludes flavored suffixes (味/酱/汁/茶/干/糖/酒/醋/饼干) except 豆腐干 and 牛肉干', () => {
    expect(parseDiet('薯条蘸番茄酱，喝柚子茶、苹果汁，吃草莓味饼干和芒果干、玉米糖')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('晚饭喝了点葡萄酒和苹果醋')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('下午吃了豆腐干和牛肉干')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: ['豆腐干', '牛肉干'],
      eatenOut: false,
    })
  })

  it('ignores negated foods and eatenOut unless a later eating verb cancels negation', () => {
    expect(parseDiet('今天没吃菜，没吃水果，没有牛奶，不吃香菜，没买草莓')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('没吃晚饭，吃了苹果；没点外卖，自己炒了西兰花和鸡胸肉')).toEqual({
      fruits: ['苹果'],
      vegetables: ['西兰花'],
      proteins: ['鸡胸肉'],
      eatenOut: false,
    })
    expect(parseDiet('没吃早饭吃了苹果')).toEqual({
      fruits: ['苹果'],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('没忍住吃了西瓜')).toEqual({
      fruits: ['西瓜'],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    expect(parseDiet('没买奶茶喝了牛奶，没做饭点了外卖')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: ['牛奶'],
      eatenOut: true,
    })
    expect(parseDiet('不吃猪肉改吃鸡胸肉，没吃饱又吃了个蛋')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: ['鸡胸肉', '鸡蛋'],
      eatenOut: false,
    })
    expect(parseDiet('吃了苹果没吃香蕉')).toEqual({
      fruits: ['苹果'],
      vegetables: [],
      proteins: [],
      eatenOut: false,
    })
    for (const clause of [
      '没吃水果',
      '没怎么吃菜',
      '没怎么吃青菜',
      '没点外卖',
      '不吃香菜',
      '没吃了',
      '太晚了没吃了苹果',
      '没有吃了西瓜',
      '不吃了草莓',
      '没喝了牛奶',
      '没点了外卖',
    ]) {
      expect(parseDiet(clause)).toEqual({
        fruits: [],
        vegetables: [],
        proteins: [],
        eatenOut: false,
      })
    }
    expect(parseDiet('中午食堂，晚上没下馆子')).toEqual({
      fruits: [],
      vegetables: [],
      proteins: [],
      eatenOut: true,
    })
    const eatenOutWords = [
      '外卖',
      '食堂',
      '饭店',
      '餐厅',
      '下馆子',
      '堂食',
      '外食',
      '馆子',
      '火锅店',
      '面馆',
      '麦当劳',
      '肯德基',
      '外面吃',
      '在外吃',
      '聚餐',
    ]
    for (const word of eatenOutWords) {
      expect(parseDiet(`今天${word}`).eatenOut).toBe(true)
      expect(parseDiet(`今天没去${word}`).eatenOut).toBe(false)
    }
  })

  it('attributes 昨日饮食 and field aliases to the day before via parseDiaryRows', () => {
    const diary = [
      '# 2026-12-13 周日',
      '',
      '昨日饮食：早鸡蛋牛奶，午外卖，晚炒娃娃菜；柚子半个',
      '今日三餐：早豆浆鸡蛋，午青菜豆腐',
      '',
      '## 昨日总结',
      '',
      '昨日饮食：正文里的不算 苹果 西瓜',
    ].join('\n')

    const rows = parseDiaryRows(diary, '2026-12-13', dietLedger.fields)
    expect(rows).toEqual([
      {
        date: '2026-12-12',
        source: { kind: 'diary', diaryDate: '2026-12-13' },
        cells: { 饮食: '早鸡蛋牛奶，午外卖，晚炒娃娃菜；柚子半个' },
      },
      {
        date: '2026-12-13',
        source: { kind: 'diary', diaryDate: '2026-12-13' },
        cells: { 饮食: '早豆浆鸡蛋，午青菜豆腐' },
      },
    ])

    const aliasRows = parseDiaryRows(
      '昨日饮食情况：苹果\n今日吃了什么：菠菜\n',
      '2026-12-13',
      dietLedger.fields,
    )
    expect(aliasRows.map((r) => [r.date, r.cells['饮食']])).toEqual([
      ['2026-12-12', '苹果'],
      ['2026-12-13', '菠菜'],
    ])
  })
})
