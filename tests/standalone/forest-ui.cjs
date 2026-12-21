function forestUI(page, zh = false) {
    const forest=page.getByTestId('forest-page');
    const settingsName=zh?'森林设置':'Forest settings',closeName=zh?'关闭':'Close';
    const moreName=zh?'更多':'More';
    const settings=page.getByRole('dialog',{name:settingsName,exact:true});
    const more=page.getByRole('dialog',{name:moreName,exact:true});
    const stage=settings.getByRole('combobox',{name:zh?'底图阶段':'Background stage',exact:true});
    const sceneCard=id=>settings.locator('[data-forest-scene-option="'+id+'"]');
    const settingsButton=forest.getByRole('button',{name:settingsName,exact:true});
    const moreButton=forest.getByRole('button',{name:moreName,exact:true});
    async function open() {
        if(!await settings.isVisible())await settingsButton.click();
        await settings.waitFor();
    }
    async function close() {
        await settings.locator('footer').getByRole('button',{name:closeName,exact:true}).click();
        await settings.waitFor({state:'detached'});
    }
    async function inSettings(action) {
        await open();
        try { return await action(); } finally { await close(); }
    }
    return {settings,more,stage,sceneCard,settingsButton,moreButton,open,close,
        scene:{
            selectOption:id=>inSettings(()=>sceneCard(id).click()),
            inputValue:()=>inSettings(()=>settings.locator('[data-forest-scene-option][aria-pressed=true]').getAttribute('data-forest-scene-option')),
        },
        stagePreference:{
            selectOption:mode=>inSettings(()=>stage.selectOption(mode)),
            inputValue:()=>inSettings(()=>stage.inputValue()),
        },
        async drawer(name) {
            await moreButton.click();
            await more.getByRole('button',{name,exact:true}).click();
        },
    };
}
module.exports={forestUI};
