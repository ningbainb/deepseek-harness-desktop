import { describe, expect, it } from 'vitest'
import { planGoal } from '../src/ningbaiuse-sequence.ts'

describe('a control question that clarifies an existing goal', () => {
  it.each([
    'I want to save the Project settings. Which Save button belongs to the Project group?',
    'I would like to rename the Draft entry. Which Rename control is in that section?',
    'I need to export the invoice. Which button do I use?',
    '保存 Personal 分组的设置，请选这个分组的 Save 按钮。',
    '更新草稿区的记录，请指出该分组的 Update 控件。',
  ])('keeps the single-target matcher for %s', goal => {
    expect(planGoal(goal)).toBeUndefined()
  })

  it.each([
    'I want to open Preferences. Which Save button belongs to the Personal group?',
    'I want to save the Draft settings. Which Save button belongs to the Live group?',
    'I want to save the Personal settings. Then click the Save button in the Project group.',
    'I want to apply changes only if the status is Ready. Which Apply button is in this group?',
    'I want to open the Draft group or save Published. Which Save button should I use?',
    'I want to save the Project settings. Which Save button belongs to Staging? Never click Archive.',
    '先打开个人分组，然后选择项目分组的 Save 按钮。',
    '保存草稿区的设置，请选另一个分组的提交按钮。',
    '如果状态是就绪再保存设置，请选这个分组的 Save 按钮。',
  ])('preserves additional operations, other groups and restrictions in %s', goal => {
    expect(planGoal(goal)).toBeDefined()
  })
})
