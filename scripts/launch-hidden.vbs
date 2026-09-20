Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(files.GetParentFolderName(WScript.ScriptFullName))
electron = root & "\node_modules\electron\dist\electron.exe"
shell.Run """" & electron & """ """ & root & """ --hidden", 0, False
