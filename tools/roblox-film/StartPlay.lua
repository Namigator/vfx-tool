-- Studio plugin that film.ps1 lays in the plugins folder while its own Studio opens: presses Play there without the
-- keyboard. Any other place that is opened meanwhile lacks the marker and is left alone.
-- (Not game.Loaded: a place being edited never fires it.)
if not game:GetService("RunService"):IsEdit() then return end
if not game:GetService("ReplicatedStorage"):WaitForChild("VfxFilmPlace", 15) then return end
print("Stage: opened")
task.wait(4)
for attempt = 1, 3 do
	local ok, problem = pcall(function() game:GetService("StudioTestService"):ExecutePlayModeAsync({}) end)
	if ok then return end
	print("Stage: Play refused:", problem)
	task.wait(4)
end
