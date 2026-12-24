Option Explicit

Dim args, command, index, shell, result
Set args = WScript.Arguments
If args.Count = 0 Then WScript.Quit 1

command = ""
For index = 0 To args.Count - 1
    command = command & " " & Chr(34) & args(index) & Chr(34)
Next

Set shell = CreateObject("WScript.Shell")
result = shell.Run(Trim(command), 0, True)
WScript.Quit result
