export async function confirmTrashDrafts(paths: string[], allowSave: boolean) {
  const discard = '放弃修改并移到废纸篓'
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'warning',
    title: '未保存的修改',
    message: '有 ' + paths.length + ' 个文件尚未保存，如何处理？',
    detail:
      '废纸篓只能恢复已保存的内容。放弃修改会丢失以下文件的未保存内容。\n' +
      paths.join('\n').slice(0, 60000),
    buttons: allowSave ? ['取消', '保存后移到废纸篓', discard] : ['取消', discard],
    defaultId: 0,
    cancelId: 0,
  })
  if (response === (allowSave ? 2 : 1)) return 'discard'
  return allowSave && response === 1 ? 'save' : 'cancel'
}
